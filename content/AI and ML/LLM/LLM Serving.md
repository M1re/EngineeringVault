---
publish: true
title: LLM Serving
created: 2026-12-07
modified: 2026-12-07T14:44:30.889Z
published: 2026-12-07T14:44:30.889Z
tags:
  - llm
  - self-hosting
  - inference
  - gpu
summary: "Как vLLM держит много запросов на одном GPU: continuous batching, PagedAttention, расчёт GPU под параллельные запросы, баланс throughput и latency и multi-LoRA."
status: done
---

> [!summary]
> Хаб [[Model Adaptation and Self-Hosting]] разбирает, когда держать модель у себя, сколько видеопамяти нужно весам, runtimes и OpenAI-совместимый API; [[How LLMs Work]] — prefill, decode и KV cache.
> Эта заметка — о том, как vLLM упаковывает много запросов на один GPU (continuous batching, PagedAttention), как посчитать GPU под нужное число параллельных запросов, какие настройки двигают throughput и latency и как обслуживать много LoRA-адаптеров на одной базе.
> Senior должен уметь посчитать, сколько чатов выдержит GPU, и объяснить, почему рост throughput может замедлить каждого пользователя.

## Continuous Batching

Почему один запрос к своей модели на 8B почти не нагружает вычислители GPU, а при static batching короткие ответы ждут самый длинный?

Decode пишет один токен за шаг и на каждом шаге читает из памяти все веса модели ([[How LLMs Work]]). Считать при этом почти нечего, и вычислители GPU простаивают.

Batching это исправляет: одно чтение весов обслуживает сразу N последовательностей. Пока шаг упирается в память, а не в вычисления, лишняя последовательность в batch добавляет только чтение своего KV cache, а оно растёт с длиной её контекста. Предел наступает, когда кончаются вычисления или память под KV cache. Это наш вывод из механизма decode, а не замер.

`Static batching` (request-level) собирает batch и гоняет его, пока не закончит последняя последовательность. Короткий ответ «да» закончился на пятом шаге, но его место пустует до конца самого длинного ответа. Новые запросы всё это время стоят в очереди.

Orca (Yu et al., OSDI 2022) предложила `iteration-level scheduling`: scheduler запускает модель ровно на одну итерацию над batch и потом решает заново. Закончившаяся последовательность уходит сразу, а ждущая занимает её место со следующего шага. vLLM в документации называет свою схему continuous batching. Аналогия: автобус подбирает пассажиров на каждой остановке (на каждом шаге decode), а не ждёт на конечной, пока выйдут все.

В vLLM scheduler работает в процессе Engine Core и на каждом шаге решает, какие запросы выполнять. Размер шага ограничивают `max_num_seqs` (максимум последовательностей в одной итерации) и `max_num_batched_tokens` (максимум токенов в одной итерации). Их значения по умолчанию зависят от контекста запуска и GPU; смотрите лог старта или `--help`.

### Chunked Prefill

Prefill длинного промпта обрабатывает тысячи токенов за раз. Если отдать ему весь шаг, остальные последовательности на этом шаге не получат ни одного токена, и их ответы на экране замрут.

`Chunked prefill` режет prefill на куски и смешивает их с decode. В V1 он включён по умолчанию, когда это возможно. Порядок одного шага:

1. Scheduler сначала ставит в batch все ждущие decode.
2. Оставшийся бюджет `max_num_batched_tokens` получают prefill ждущих запросов.
3. Prefill, который не влезает в остаток, режется по размеру остатка.

## PagedAttention

На GPU 80 ГБ веса заняли 16 ГБ, а сервер держит лишь горстку параллельных запросов. Куда делась память?

В KV cache. Каждый токен каждой активной последовательности хранит там keys и values, и этот объём растёт с длиной контекста и числом запросов. В системах до vLLM память KV cache ещё и терялась на фрагментации и дублировании, что ограничивало размер batch ([[How LLMs Work]]).

`PagedAttention` хранит KV cache так, как ОС хранит виртуальную память процесса:

1. Память под KV cache делится на блоки. Блок хранит keys и values фиксированного числа токенов. В статье это 16 токенов на блок.
2. У каждого запроса есть `block table` — таблица «логический блок → физический блок», как page table у процесса.
3. Физические блоки выдаются по мере того, как генерируются новые токены.
4. Поэтому память теряется только в недозаполненном последнем блоке запроса.

Тот же block table даёт sharing. При parallel sampling (`n > 1`) или beam search несколько последовательностей ссылаются на одни физические блоки промпта, и у каждого блока есть счётчик ссылок. Когда последовательность пишет в общий блок, vLLM копирует только этот блок: `copy-on-write` на уровне блоков.

### Automatic Prefix Caching

`Automatic prefix caching` (APC) — prompt caching внутри vLLM. Новый запрос с тем же префиксом, что у одного из прежних, берёт его KV cache и не повторяет prefill этой части. Поэтому APC сокращает только TTFT и не ускоряет генерацию новых токенов.

Ключ кэша — hash блока по его токенам и по всем токенам префикса перед ним. Кэшируются только полные блоки; при нехватке места вытесняется тот из свободных блоков (на него не ссылается ни один запрос), который дольше всех не использовался. Включается флагом `--enable-prefix-caching`, выключается `--no-enable-prefix-caching`; проверьте, включён ли он в вашей версии.

### Preemption

Блоки кончились, а запросы в batch ещё растут. Статья описывает два выхода: скопировать блоки вытесненного запроса в память CPU (swapping) или выбросить их и пересчитать KV cache позже (recomputation). Текущая документация vLLM описывает второй путь. Запрос не падает, а вытесняется и пересчитывается позже; это видно как рост задержки и счётчика вытеснений.

## GPU Sizing

Сколько GPU нужно, чтобы держать 50 одновременных чатов на модели 8B с контекстом 8K?

При старте vLLM загружает веса, прогревает модель и захватывает CUDA graphs. На CUDA и ROCm KV cache затем получает память, которая реально осталась свободной, минус измеренная временная память и запас. По умолчанию (на дату заметки) `gpu_memory_utilization` равен 1.0 с таким расширяемым KV cache и 0.92 на остальных платформах.

Это лимит одного экземпляра vLLM, и на CUDA любое значение ниже 1.0 отнимает память именно у KV cache. Свободную память vLLM меряет один раз, после прогрева, и не видит более поздних выделений. Процесс, который займёт тот же GPU позже, в расчёт не попадёт.

### Arithmetic

Наша оценка, а не benchmark. Доля 0.9 — наше допущение (например, GPU делится с другим процессом), а не default. Модель — Llama 3 8B в bf16, 128 KiB KV cache на токен ([[How LLMs Work]]).

| Шаг | Результат |
|---|---|
| VRAM одного GPU | 80 ГБ |
| × 0.9 (допущение) | 72 ГБ |
| − веса 8B в bf16 (≈16 ГБ, хаб) | 56 ГБ |
| − накладные расходы (допущение ≈5 ГБ) | ≈51 ГБ под KV cache |
| ÷ 128 KiB на токен | ≈389K токенов |
| ÷ 8 192 токенов на запрос (1 GiB на запрос) | ≈47 запросов полной длины |

Ответ: один GPU на 80 ГБ — впритык к 50 чатам, если каждый заполняет все 8K. С default 1.0 на CUDA пул был бы больше.

Гадать не нужно: при старте vLLM пишет в лог `GPU KV cache size: <N> tokens, Maximum concurrency for <max_model_len> tokens per request: <X>x`. Это итог таблицы, посчитанный самим сервером.

```bash
# Llama 3 8B на одном GPU, лимиты под чаты по 8K
vllm serve meta-llama/Meta-Llama-3-8B-Instruct \
  --gpu-memory-utilization 0.9 \
  --max-model-len 8192 \
  --max-num-seqs 64
# --gpu-memory-utilization: 10% GPU остаётся другому процессу, KV cache меньше
# --max-model-len: без этого флага берётся весь контекст модели из её конфига
```

Если запросов помещается мало, основные рычаги:

1. **Ограничить `max_model_len` и `max_num_seqs`** — документированный способ уменьшить память. `max_model_len` — длина промпта и ответа вместе.
2. **FP8 KV cache** через `--kv-cache-dtype` (default `auto`, то есть dtype модели). Он заметно уменьшает память под KV cache, и в пул влезает больше токенов. Внутренности — в [[LLM Quantization]].
3. **Квантованные веса**: меньше весов — больше места под пул. Форматы — в [[LLM Quantization]].
4. **Больше GPU.** `--tensor-parallel-size` делит параметры каждого слоя между GPU одного узла. Цена — синхронизация между GPU, которая при росте этого значения может стать избыточной. Для нескольких узлов добавляют `--pipeline-parallel-size`: он делит модель по слоям.

Таблица считает каждый запрос на полную длину. В реальном чате контексты разные, поэтому планируйте по p95 длины контекста, а не по среднему: несколько длинных диалогов съедают пул, рассчитанный на средние (наше рассуждение).

## Throughput vs Latency

Подняли `max_num_seqs`, throughput вырос в разы, а пользователи жалуются, что чат печатает медленнее. Почему?

Потому что это разные метрики:

- `throughput` — output-токенов в секунду на весь сервер;
- TTFT и ITL — то, что чувствует один пользователь ([[How LLMs Work]]);
- `goodput` — максимальная частота запросов, при которой выполняется цель по SLO (например, 90% запросов укладываются в TTFT и TPOT). Определение — из DistServe (Zhong et al., 2024).

Больше последовательностей в шаге — больше работы на каждом шаге. Сервер в сумме выдаёт больше токенов в секунду, но шаг каждого пользователя длится дольше, и ITL растёт (наш вывод из механизма). Под нагрузкой запросы ждут места в batch, и растёт TTFT.

Второй конфликт — prefill против decode. Документация vLLM описывает направление `max_num_batched_tokens` так:

| `max_num_batched_tokens` | Эффект |
|---|---|
| меньше (например, 2048) | лучше ITL: меньше prefill тормозят decode |
| больше | лучше TTFT: за шаг проходит больше токенов prefill |
| > 8192 | рекомендуется для максимального throughput, особенно у маленьких моделей на больших GPU |

Интерактивному чату нужны SLO на TTFT и ITL, умеренный `max_num_seqs` и меньший бюджет токенов. Ночной batch-задаче важен только общий throughput: большой batch и большой бюджет. На одном сервере одна настройка будет плохой для одной из нагрузок.

Мерить нужно при целевой параллельности. `vllm bench serve` по умолчанию показывает перцентили TTFT, TPOT и ITL, а `--goodput` принимает SLO парами вида `ttft:500` (значения в мс).

В проде смотрите `/metrics` с префиксом `vllm:`. Очередь и batch — `vllm:num_requests_waiting` и `vllm:num_requests_running`. Доля занятых блоков KV cache от 0 до 1 — `vllm:kv_cache_usage_perc`. Счётчик вытеснений — `vllm:num_preemptions`. Гистограммы задержек — `vllm:time_to_first_token_seconds` и `vllm:inter_token_latency_seconds`.

## Multi-LoRA Serving

Как обслуживать 20 дообученных адаптеров клиентов на одной базе, не держа 20 копий модели?

LoRA-адаптер — маленькая пара матриц `B·A` поверх замороженной базы, и работает он только со своей базой ([[Model Adaptation and Self-Hosting]]). Значит, база в видеопамяти одна, а адаптер применяется к ней по запросу.

vLLM поддерживает multi-LoRA. Сервер запускают с `--enable-lora` и `--lora-modules {name}={path}`, а запрос выбирает адаптер полем `model`. Запросы к адаптеру идут параллельно с запросами к базе и, если `max_loras` достаточно велик, с запросами к другим адаптерам.

Смешанный batch возможен благодаря batched kernels. Punica считает LoRA разных адаптеров в одних операциях GPU при одной копии базы. S-LoRA держит все адаптеры в основной памяти, подгружает на GPU только нужные работающим запросам и ведёт веса адаптеров в общем пуле памяти.

Лимиты vLLM:

- `--max-loras` — максимум адаптеров в одном batch (default 1);
- `--max-lora-rank` — максимальный rank (default 16); ставьте максимальный rank ваших адаптеров, лишний запас тратит память;
- `--max-cpu-loras` — сколько адаптеров хранить в памяти CPU, не меньше `max_loras`.

Адаптеры можно подключать на ходу: POST `/v1/load_lora_adapter` и `/v1/unload_lora_adapter` при `VLLM_ALLOW_RUNTIME_LORA_UPDATING=True`. vLLM сам предупреждает о рисках безопасности и допускает это в проде только в изолированной, полностью доверенной среде.

На стороне .NET адаптер — просто имя модели. Сценарий «что было бы, если» для учебного проекта: у каждого партнёрского агентства свой адаптер тона описаний.

```csharp
using Microsoft.Extensions.AI;
using OpenAI;

public sealed class PartnerAdapterResolver(OpenAIClient vllm)
{
    // Имя адаптера совпадает с name из --lora-modules на сервере vLLM.
    // Оно уходит в поле model, и vLLM применяет этот адаптер к базе.
    public IChatClient ForPartner(string partnerCode) =>
        vllm.GetChatClient($"partner-{partnerCode}").AsIChatClient();
}
```

Unmerged LoRA добавляет вычисления на каждом шаге. Если почти весь трафик идёт в один адаптер, его выгоднее влить в веса (`W + B·A`) и поднять отдельный deployment (наша оценка).

## Pitfalls & Trade-offs

1. **`max_model_len` оставили по модели.** Модель умеет 128K, флаг не задан, и vLLM берёт контекст из конфига. Сервер либо не стартует с ошибкой о нехватке KV cache для `max_model_len`, либо лог старта показывает низкую «Maximum concurrency» для 128K. Выигрыш: длинные контексты. Цена: несколько длинных диалогов занимают пул, которого хватило бы на десятки чатов.
2. **Throughput-настройка на интерактивном endpoint.** Большой `max_num_seqs` даёт красивые токены в секунду на дашборде, а ITL каждого пользователя выходит за SLO. Выигрыш: дешевле токен. Цена: медленный чат. Чат и batch-задачи разводят по разным deployments.
3. **GPU считают только по весам.** «8B в bf16 — 16 ГБ, карты на 24 ГБ хватит». Под KV cache остаётся несколько гигабайт, а один запрос на 8K — 1 GiB, так что параллельных чатов единицы (наша оценка по той же арифметике).
4. **Preemption принимают за случайные тормоза.** Ошибок нет, только всплески p99. Смотрите `vllm:num_preemptions` и `vllm:kv_cache_usage_perc`. Документированные рычаги: меньше `max_num_seqs` или `max_num_batched_tokens`, больше tensor или pipeline parallelism.
5. **Горячих адаптеров больше `max_loras`.** Выигрыш: один GPU на много клиентов. Цена: вычисления LoRA на каждом шаге и ожидание места в batch для лишних адаптеров.

## In Production

Что было бы, если: учебный проект обслуживал бы open-weight модель на 8B своим vLLM. Своей модели в проекте нет; ниже типичная ошибка, а не код проекта.

Ночной `TourDescriptionJob` пишет описания туров и делит один vLLM с интерактивным `TourChatService`. Задача стартует 2 000 запросов разом.

```csharp
// ❌ BAD: 2 000 запросов одновременно в тот же vLLM, что обслуживает чат
// (фрагмент TourDescriptionJob: tours, chat, BuildPrompt, ct приходят снаружи)
var tasks = tours.Select(tour => chat.GetResponseAsync(BuildPrompt(tour), cancellationToken: ct));
var descriptions = await Task.WhenAll(tasks);
```

Симптом: TTFT чата растёт с долей секунды до десятков секунд. В `/metrics` сотни запросов в `vllm:num_requests_waiting`, `vllm:kv_cache_usage_perc` около 1 и растущий `vllm:num_preemptions`. Клиент обрывает запрос по таймауту: у голого `HttpClient` по умолчанию 100 s (`OperationCanceledException` с вложенным `TimeoutException`), а у `OpenAIClient` свой `NetworkTimeout` (по умолчанию тоже 100 s) и своя retry policy.

Причина: по умолчанию scheduler обслуживает запросы в порядке прихода (`fcfs`). Длинные промпты задачи занимают блоки KV cache и места в batch, а запрос чата стоит за ними в очереди.

```csharp
// ✅ GOOD: не больше 16 запросов задачи в полёте
using var gate = new SemaphoreSlim(16);
var tasks = tours.Select(async tour =>
{
    await gate.WaitAsync(ct); // очередь у нас, а не в vLLM
    try { return await chat.GetResponseAsync(BuildPrompt(tour), cancellationToken: ct); }
    finally { gate.Release(); }
});
var descriptions = await Task.WhenAll(tasks);
```

Вторая половина исправления — на сервере: явные `--max-model-len 8192` и `--max-num-seqs`, чтобы batch не брал больше последовательностей, чем помещается в пул. Лучше всего — отдельный deployment для batch-задачи. Есть и `--scheduling-policy priority`: меньшее значение приоритета обслуживается раньше. Признак, что исправление сработало: TTFT чата снова в SLO, а задача заканчивается позже.

## Questions

> [!qard]- Что такое continuous batching и почему он даёт больше throughput по сравнению со static batching?
> Scheduler пересобирает batch на каждом шаге decode: закончившаяся последовательность уходит, ждущая занимает её место. Orca назвала это iteration-level scheduling, vLLM — continuous batching.
> Decode упирается в чтение весов из памяти, а одно чтение обслуживает весь batch. Static batching держит пустые места до конца самого длинного ответа, continuous — нет.
> Цена: больше работы на шаге, поэтому ITL каждого пользователя растёт. Размер шага ограничивают `max_num_seqs` и `max_num_batched_tokens`.

> [!qard]- Как работает PagedAttention и что даёт блочное хранение KV cache?
> KV cache делится на блоки фиксированного числа токенов (в статье 16). У запроса есть block table «логический блок → физический», блоки выдаются по мере генерации, теряется только хвост последнего блока.
> Тот же механизм даёт sharing: блоки промпта общие для `n > 1` и beam search, со счётчиком ссылок и copy-on-write. Prefix caching хэширует полные блоки по префиксу и пропускает повторный prefill.
> Когда блоки кончаются, vLLM вытесняет запрос и пересчитывает его позже: запрос не падает, но его задержка растёт.

> [!qard]- Сколько одновременных запросов выдержит GPU 80 ГБ с моделью 8B на контексте 8K и что делать, если мало?
> Наша оценка: 80 × 0.9 (допущение) = 72 ГБ, минус 16 ГБ весов и около 5 ГБ накладных — около 51 ГБ. При 128 KiB на токен у Llama 3 8B это около 389K токенов, то есть около 47 запросов по 8K.
> Точное число сервер пишет при старте: «Maximum concurrency for N tokens per request».
> Рычаги: ограничить `max_model_len` и `max_num_seqs`, FP8 KV cache, квантованные веса, tensor parallelism (цена — синхронизация между GPU). Планируют по p95 длины контекста, а не по среднему.

> [!qard]- Throughput вырос, а пользователи жалуются на скорость. Что происходит и как настраивать сервер под чат и под batch?
> Throughput — токены в секунду на весь сервер, а пользователь чувствует TTFT и ITL. Больше последовательностей в шаге — дольше шаг и выше ITL; под нагрузкой растёт очередь и TTFT. Честная метрика — goodput: частота запросов, при которой выполняется SLO.
> Меньший `max_num_batched_tokens` улучшает ITL, больший — TTFT и throughput.
> Чату — умеренные лимиты и SLO, batch-задаче — большой batch, лучше на отдельном deployment. Мерить через `vllm bench serve` при целевой параллельности.

> [!qard]- Как обслуживать много LoRA-адаптеров на одной базе и где предел?
> База одна, адаптеры применяются по запросу: `--enable-lora`, `--lora-modules name=path`, адаптер выбирается полем `model`. Batched kernels (Punica, S-LoRA) позволяют смешивать в одном batch разные адаптеры и базу.
> Предел — `max_loras` (адаптеров в одном batch, default 1), `max_lora_rank` и память; лишние адаптеры ждут места в batch.
> Unmerged LoRA стоит вычислений на каждом шаге, поэтому самый нагруженный адаптер выгоднее влить в веса и вынести в отдельный deployment. Runtime-загрузку адаптеров наружу не открывают.

## Related

- [[Model Adaptation and Self-Hosting]] — хаб: когда self-hosting, VRAM весов, runtimes, LoRA.
- [[How LLMs Work]] — prefill, decode, KV cache, TTFT и ITL.
- [[LLM Quantization]] — квантование весов и KV cache.
- [[Fine-Tuning]] — откуда берутся адаптеры.
- [[LLM in Production]] — задержка, стоимость и деградация на уровне приложения.
- [[LLM Observability]] — метрики и трассировка LLM-вызовов.

## References

- System.ClientModel source — ClientPipeline (DefaultNetworkTimeout): https://github.com/Azure/azure-sdk-for-net/blob/main/sdk/core/System.ClientModel/src/Pipeline/ClientPipeline.cs
- Yu et al., 2022 — Orca: A Distributed Serving System for Transformer-Based Generative Models (OSDI 2022): https://www.usenix.org/conference/osdi22/presentation/yu
- Kwon et al., 2023 — Efficient Memory Management for LLM Serving with PagedAttention: https://arxiv.org/abs/2309.06180
- vLLM blog — vLLM: Easy, Fast, and Cheap LLM Serving with PagedAttention: https://vllm.ai/blog/2023-06-20-vllm
- vLLM — Documentation home: https://docs.vllm.ai/en/latest/
- vLLM — Engine arguments: https://docs.vllm.ai/en/latest/configuration/engine\_args/
- vLLM — Optimization and tuning: https://docs.vllm.ai/en/latest/configuration/optimization/
- vLLM — Conserving memory: https://docs.vllm.ai/en/latest/configuration/conserving\_memory/
- vLLM — Architecture overview: https://docs.vllm.ai/en/latest/design/arch\_overview/
- vLLM — Automatic prefix caching: https://docs.vllm.ai/en/latest/features/automatic\_prefix\_caching/
- vLLM — Prefix caching design: https://docs.vllm.ai/en/latest/design/prefix\_caching/
- vLLM — Quantized KV cache: https://docs.vllm.ai/en/latest/features/quantization/quantized\_kvcache/
- vLLM — Parallelism and scaling: https://docs.vllm.ai/en/latest/serving/parallelism\_scaling/
- vLLM — Metrics: https://docs.vllm.ai/en/latest/design/metrics/
- vLLM — `vllm bench serve`: https://docs.vllm.ai/en/latest/cli/bench/serve/
- vLLM — LoRA adapters: https://docs.vllm.ai/en/latest/features/lora/
- vLLM source — scheduler config: https://raw.githubusercontent.com/vllm-project/vllm/main/vllm/config/scheduler.py
- vLLM source — KV cache utils: https://raw.githubusercontent.com/vllm-project/vllm/main/vllm/v1/core/kv\_cache\_utils.py
- DistServe (Zhong et al., 2024): https://arxiv.org/abs/2401.09670
- S-LoRA: https://arxiv.org/abs/2311.03285
- Punica: https://arxiv.org/abs/2310.18547
- Microsoft Learn — HttpClient.Timeout: https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclient.timeout
- Microsoft Learn — HttpClient.SendAsync: https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclient.sendasync
- Microsoft Learn — SemaphoreSlim.WaitAsync: https://learn.microsoft.com/en-us/dotnet/api/system.threading.semaphoreslim.waitasync
