---
publish: true
title: LLM Quantization
created: 2026-12-07
modified: 2026-12-07T14:44:30.827Z
published: 2026-12-07T14:44:30.827Z
tags:
  - llm
  - quantization
  - self-hosting
  - gpu
summary: Как устроен квантованный вес, чем GPTQ и AWQ отличаются от простого округления, как выбрать GGUF-файл, как измерить потерю качества и зачем квантовать KV cache.
status: done
---

> [!summary]
> Хаб [[Model Adaptation and Self-Hosting]] уже объясняет, что такое квантование, как считать видеопамять и что такое GPTQ, AWQ и GGUF в одну строку.
> Эта заметка идёт глубже: как кодируется один вес, чем GPTQ, AWQ и k-quants отличаются по механике, как измерить потерю качества и как сжать KV cache.
> На собеседовании senior объясняет, почему «4 бита» занимают больше 4 бит, почему perplexity — слабый гейт и почему квантованная модель не обязательно быстрее.

## Encoding a Weight

Что на самом деле лежит в 4-битном весе, и как runtime получает из него обратно число для умножения?

В файле лежит маленькое целое `q` и параметры, общие для группы весов. Перед умножением runtime восстанавливает из них приближённое число.

Параметров два. `scale` (S) — размер одного целого шага в исходных единицах. `zero-point` (Z) — целое, которое изображает 0.0. Восстановление: `x ≈ S · (q − Z)`, а разница с исходным весом — ошибка округления.

- **Asymmetric** хранит и scale, и zero-point и покрывает точный диапазон весов.
- **Symmetric** считает диапазон равным `[-a, a]`, фиксирует Z = 0 и хранит только scale. Математика дешевле, но если веса сдвинуты в одну сторону от нуля, часть значений пропадает зря.

У int8 всего 256 значений, у int4 — 16, поэтому ошибку округления даёт любой метод. Самый простой метод — `round-to-nearest` (RTN): поделить вес на scale и округлить до ближайшего целого.

Сколько весов делят один scale, решает granularity: per-tensor (один scale на тензор), per-channel (по одному на выходной канал), per-group (по одному на группу подряд идущих весов, например 128). Почему не один scale на весь тензор? Один большой выброс (outlier) растягивает диапазон, и все остальные веса получают слишком грубый шаг:

```csharp
// Symmetric int4 для блока из 8 весов: Z = 0, q от -8 до 7
static float[] RoundTripInt4(float[] block)
{
    float scale = block.Max(w => MathF.Abs(w)) / 7f;    // самый большой вес получает q = 7
    return block
        .Select(w => Math.Clamp(MathF.Round(w / scale), -8f, 7f) * scale) // квантуем и сразу восстанавливаем
        .ToArray();
}

float[] normal  = [0.12f, -0.05f, 0.15f, -0.09f, 0.08f, -0.14f, 0.11f, -0.02f];
float[] outlier = [0.12f, -0.05f, 0.15f, -0.09f, 0.08f, -0.14f, 0.11f, 2.5f];

Console.WriteLine(string.Join(", ", RoundTripInt4(normal)));  // scale ≈ 0.021: ошибка каждого веса не больше 0.011
Console.WriteLine(string.Join(", ", RoundTripInt4(outlier))); // scale ≈ 0.357: все семь малых весов стали 0, выжил только 2.5
```

Маленькая группа сужает диапазон, но каждая группа платит битами за свой scale. Большинство low-bit методов квантуют по группам. Transformers по умолчанию даёт GPTQ группы по 128 весов; размер 128 стоит и в статье AWQ, и в примерах vLLM, где модель называют `-W4A16-G128`.

Отсюда и «4 бита», которые стоят 4.5. GGUF `Q4_K` хранит super-block из 8 блоков по 32 веса, а вес восстанавливается так: `w = q * block_scale(6-bit) + block_min(6-bit)`. Итог — 4.5 бита на вес (bpw). Scale и min блока добавляют 12 бит на 32 веса (0.375 бита на вес), ещё 0.125 — fp16 scale и min всего super-block (2 × 16 бит на 256 весов): 4 + 0.375 + 0.125 = 4.5 (наша арифметика по `block_q4_K` в `ggml-common.h`).

Квантовать можно только веса или веса вместе с активациями:

- **Weight-only** (W4A16, W8A16): веса лежат в низкой точности, активации остаются в bf16/fp16, kernel восстанавливает веса перед каждым matmul. Так работают bitsandbytes 4-bit, AWQ, GPTQ, HQQ.
- **Weights + activations** (W8A8): matmul идёт в низкой точности, и для этого нужна поддержка железа. Для FP8 обычно берут формат E4M3: 4 бита экспоненты и 3 бита мантиссы. FP8 matmul требует поддержки в железе, например NVIDIA с compute capability 8.9+ (Ada, Hopper, Blackwell). На Turing и Ampere vLLM запускает FP8-модели только как weight-only W8A16.

Быстрее ли квантованная модель? Не обязательно. Восстановление весов добавляет работу каждому matmul, и Hugging Face предупреждает, что время inference часто не падает, а растёт. Выигрыш бывает при decode: генерация по одному токену в основном читает веса из памяти, а 4-битные веса — это четверть данных bf16. Эта экономия может перевесить цену восстановления. Prefill и большие батчи упираются в вычисления, там помогают методы weights + activations.

Всё в этой заметке — `PTQ` (post-training quantization): уже обученную модель квантуют, не меняя того, что она выучила. `QAT` симулирует квантование во время обучения и даёт лучшую точность на очень малой битности, но требует обучения.

## GPTQ and AWQ

Почему нельзя просто округлить каждый вес до 4 бит, и что GPTQ и AWQ делают иначе?

RTN ломается на малой битности. В статье GPTQ на 3 битах RTN «полностью разваливается», а GPTQ держит разумную perplexity.

Оба метода — PTQ с `calibration set`. Калибровочный набор — небольшой датасет, который прогоняют через модель. По реальным активациям метод решает, как квантовать каждый слой. На 4 битах и ниже это обычно точнее, но занимает от минут до часов. Модель при этом не дообучается.

**GPTQ** работает слой за слоем. Он квантует слой по одному столбцу и подправляет ещё не квантованные столбцы, чтобы скомпенсировать ошибку округления. Поправку он считает по приближённой информации второго порядка. Идея взята из OBQ, который квантовал по одному весу. GPTQ заметил, что подходит любой фиксированный порядок, обходит все строки в одном порядке и копит обновления пакетами по блокам столбцов. Результат статьи: GPT на 175B параметров за примерно 4 GPU-часа, 3–4 бита на вес, с пренебрежимой потерей точности.

**AWQ** исходит из того, что важна малая доля весов. Защита всего 1% salient weights сильно снижает ошибку квантования. Важные каналы AWQ находит по величине **активаций**, а не самих весов. Оставить их в FP16 нельзя: смешанная точность плохо ложится на железо. Поэтому AWQ масштабирует эти каналы вверх перед округлением, и их относительная ошибка падает. AWQ не использует backpropagation и реконструкцию, поэтому не переобучается на калибровочный набор и обходится набором поменьше. Методы с реконструкцией, как GPTQ, по словам авторов AWQ, могут на нём переобучиться.

| | GPTQ | AWQ | bitsandbytes 4-bit |
|---|---|---|---|
| Идея | столбец за столбцом, компенсация ошибки | масштаб важных каналов по активациям | scale из самих весов |
| Калибровка | нужна | нужна, набор меньше | не нужна |
| Типичные биты | 3–4 | 4 в примерах vLLM | 4 (NF4 — в [[Fine-Tuning]]) |
| Когда квантуют | заранее; в Transformers может калибровать при загрузке | заранее, грузят готовый checkpoint | на лету при загрузке |

Готовый checkpoint несёт `quantization_config` в `config.json`. Transformers по нему сам выбирает квантизатор. vLLM без флага `--quantization` тоже сначала смотрит этот атрибут.

Калибровочный набор влияет на результат. Документация vLLM советует брать данные, близкие к продовым. Её пример берёт 512 сэмплов длиной до 2048 токенов.

## GGUF and K-Quants

На Hugging Face у модели двадцать GGUF-файлов: Q4\_K\_M, Q5\_K\_M, Q8\_0. Какой скачать для ноутбука и какой для сервера?

Буква `K` в имени означает k-quants: блоки весов собраны в super-blocks, у каждого блока свой scale. Legacy-типы (`Q4_0`, `Q8_0` и их `_1`-варианты) проще: RTN, 32 веса на блок, `w = q * block_scale`, а `_1` добавляет `block_minimum`. Hugging Face пишет, что они «сегодня широко не используются».

| Тип | Устройство | bpw |
|---|---|---|
| `Q4_K` | 8 блоков × 32 веса, 6-bit scale и min | 4.5 |
| `Q5_K` | та же раскладка | 5.5 |
| `Q6_K` | 16 блоков × 16 весов, 8-bit scale | 6.5625 |
| `IQ4_XS` | super-block scale, квантуют с importance matrix | 4.25 |
| `Q4_0`, `Q8_0` | legacy, RTN, один scale на 32 веса | — |

Реальный файл тяжелее базового типа. Таблица `llama-quantize` для Llama 3.1 8B даёт `Q4_K_M` 4.8944 bpw и 4.58 GiB (проверено 2026-12-07). Почему не 4.5, README не объясняет.

Для GGUF тоже есть свой калибровочный шаг — `importance matrix`. `llama-imatrix` считает её по модели и текстовому датасету, а `llama-quantize --imatrix <file>` использует её при квантовании. Подходящий imatrix уменьшает потерю точности. Для i-quants вроде `IQ4_XS` Hugging Face называет importance matrix частью устройства типа. Но imatrix участвует только в квантовании: в файл она не попадает, и при восстановлении веса runtime её не использует.

Как выбрать:

1. Возьмите самый крупный квант, который помещается в VRAM вместе с KV cache для вашего контекста.
2. Не помещается — частичный offload: `-ngl` / `--n-gpu-layers` задаёт, сколько слоёв хранить в VRAM (число, `auto` или `all`, по умолчанию `auto`). Цену в tokens/s измеряйте сами: документация описывает только флаг.
3. В Ollama смотрите тег и digest, а не имя модели. На 2026-12-07 у `llama3.1:latest` тот же digest, что у `llama3.1:8b-instruct-q4_K_M` (4.9GB), а `q8_0` — отдельный файл на 8.5GB.

## Measuring Quality Loss

Как доказать, что 4-битная модель не хуже, если perplexity почти не изменилась?

Квантованная модель — другая модель, и eval для неё прогоняют заново ([[Model Adaptation and Self-Hosting]]). Вопрос в том, какой метрикой.

`Perplexity` показывает, насколько хорошо модель предсказывает следующий токен; меньше — лучше. Это среднее по всему тексту. Редкий токен, который сменился на другой, почти не двигает среднее. Но если этот токен — кавычка в JSON или имя инструмента, ответ сломан. Ещё одно ограничение: perplexity нельзя напрямую сравнивать между моделями, особенно с разными tokenizers.

`KL divergence` сравнивает квант не с текстом, а с исходной моделью: насколько его распределение вероятностей следующего токена отличается от распределения full-precision модели. `llama-perplexity` считает её в два прогона:

1. Full-precision модель с `--kl-divergence-base <file>` сохраняет свои logits. Файл большой: 37 GiB для LLaMA 3 на Wikitext-2.
2. Квантованная модель с тем же `--kl-divergence-base <file>` и флагом `--kl-divergence` сравнивает свои logits с сохранёнными.

В отчёте есть «Same top p»: как часто обе модели дали наибольшую вероятность одному и тому же токену. Для разборщика запросов это прямой вопрос: как часто квант выбирает другой токен?

Решает всё равно task eval. Ваш golden set (валидный JSON, правильные фильтры, точность tool calls) прогоняют на том самом файле или теге, который уйдёт в прод. Методика — в [[LLM Evaluation]].

Частый вопрос на собеседовании: что лучше при одинаковой памяти — большая модель в 4 битах или меньшая в 8 или 16? Dettmers и Zettlemoyer провели больше 35 000 экспериментов на моделях от 19M до 176B. Их вывод: 4 бита почти всегда оптимальны по соотношению «общее число бит модели — zero-shot accuracy». Пример из статьи: модель на 30B в 8 битах и модель на 60B в 4 битах занимают одинаково. Обратная сторона из статьи GPTQ: большие модели квантуются легче (кроме OPT-66B), так что маленькую модель проверяйте особенно тщательно.

## KV Cache Quantization

Веса сжали в 4 раза, а 32 000 токенов контекста всё равно не влезают. Что ещё можно сжать?

KV cache растёт линейно с числом токенов ([[How LLMs Work]]). У Llama 3 8B в 16 битах это 128 KiB на токен. В 8 битах — 64 KiB. Для 32 768 токенов одной последовательности это 4 GiB против 2 GiB (наша арифметика).

Квантование KV cache — отдельная ручка, независимая от квантования весов:

```bash
# vLLM: метод квантования весов берётся из quantization_config чекпоинта, KV cache задаётся отдельно
vllm serve ./models/llama-3.1-8b-instruct-awq --kv-cache-dtype fp8

# llama.cpp: K и V задаются раздельно; квантованный V требует Flash Attention
llama-server -m ./models/llama-3.1-8b-instruct-q4_k_m.gguf -ctk q8_0 -ctv q8_0 -fa on

# Ollama: переменные окружения сервера
OLLAMA_FLASH_ATTENTION=1 OLLAMA_KV_CACHE_TYPE=q8_0 ollama serve
```

- **vLLM:** по умолчанию `auto`, то есть dtype модели. На CUDA 11.8+ доступны `fp8` (= `fp8_e4m3`) и `fp8_e5m2`, есть и другие значения. FP8 KV cache заметно уменьшает память, в неё помещается больше токенов, и растёт throughput.
- **llama.cpp:** `-ctk` и `-ctv` принимают, например, `f16` (по умолчанию), `q8_0`, `q4_0`. Если Flash Attention выключен, а V-кэш квантован, llama.cpp падает с ошибкой; это видно в исходном коде, а не в документации.
- **Ollama:** по умолчанию `f16`. Кэш квантуется, только когда включён Flash Attention; `OLLAMA_FLASH_ATTENTION=1` включает его принудительно.

Чем платят. Ollama описывает `q8_0` как половину памяти `f16` с очень малой потерей точности, обычно незаметной для качества. `q4_0` — четверть памяти и потеря от малой до средней. Ollama предупреждает, что потери `q4_0` могут сильнее проявиться на длинном контексте, — проверяйте на длинных входах.

У vLLM без калибровки все scales KV cache равны 1.0; с калибровкой их оценивают на подобранном датасете. Некоторые типы attention, например sliding-window, чувствительнее к квантованию KV cache. FP8 KV cache гарантированно экономит память. Ускорение зависит от железа и бэкенда, это проверяйте в документации vLLM.

## Pitfalls & Trade-offs

1. **«4 бита» понимают как ровно 4 бита.** `Q4_K` — это 4.5 bpw, а реальный `Q4_K_M` для Llama 3.1 8B — 4.89 bpw. Сверху идут KV cache и runtime. Модель не влезает в GPU, в который её «влезла» арифметика. Группы меньше — точнее веса, но больше бит на их scale.
2. **Perplexity как единственный гейт.** Perplexity почти не сдвинулась, а доля валидного JSON на golden set упала. Выигрыш — одна дешёвая цифра. Цена — среднее прячет редкие подмены токенов.
3. **Незакреплённый тег модели.** `llama3.1:latest` указывает на тот же файл, что и конкретный квант, только на дату проверки. Повторный `ollama pull` может принести другой файл, и поведение поменяется без единой правки кода. Закрепляйте точный тег кванта и сверяйте digest.
4. **Ждут ускорения от квантования.** Если runtime восстанавливает веса перед каждым matmul, память выигрывает, а задержка может вырасти. Замеряйте TTFT и tokens/s до и после.
5. **Квантуют KV cache для длинного контекста без eval на длинных входах.** Выигрыш — в два раза больше токенов или параллельных последовательностей в той же памяти. Цена — риск качества, который виден только на длинных входах.

## In Production

Типичная ошибка, не код проекта. Что было бы, если разборщик запросов поиска туров («тур в горы в мае до 1000 евро» → JSON фильтров) работал на локальной 8B-модели.

Команда переводит модель с `q8_0` на `q4_K_M`, чтобы освободить VRAM под параллельные запросы. Smoke-тесты проходят, perplexity в пределах шума. В проде растёт доля неверных фильтров: месяц сдвинут, валюта потеряна. Ошибок в логах нет, поиск просто хуже. Причина: квант сменили правкой одной строки, task eval никто не запускал.

```csharp
// ❌ BAD: квант сменили одной строкой (было "llama3.1:8b-instruct-q8_0"), eval не запускали
IChatClient parser = new OllamaApiClient(new Uri("http://localhost:11434"), "llama3.1:8b-instruct-q4_K_M");
```

```csharp
// ✅ GOOD: точный тег кванта и eval-гейт в CI, который сравнивает новый квант с прошлым
public sealed record ParsedTourFilter(string? Category, int? Month, decimal? PriceCap, string? Currency);
public sealed record FilterEvalCase(string Query, ParsedTourFilter Expected);

public class QuantSwapEvalTests
{
    private const string ParserModelTag = "llama3.1:8b-instruct-q4_K_M";
    private const double BaselineAccuracy = 0.94; // записан прогоном прошлого кванта (q8_0) на этом же наборе
    private const double MaxDrop = 0.02;          // допустимая потеря, решение команды
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    [Fact]
    public async Task NewQuant_KeepsFilterAccuracy()
    {
        IChatClient parser = new OllamaApiClient(new Uri("http://localhost:11434"), ParserModelTag);
        var cases = JsonSerializer.Deserialize<FilterEvalCase[]>(
            await File.ReadAllTextAsync("filter-eval-cases.json"), JsonOptions)!;

        int exact = 0;
        foreach (var c in cases)
        {
            ChatResponse response = await parser.GetResponseAsync(QueryFilterParser.BuildPrompt(c.Query));
            ParsedTourFilter? parsed = QueryFilterParser.ParseOrNull(response.Text); // null, если JSON невалиден
            if (parsed == c.Expected) exact++;                                       // record сравнивается по значениям
        }

        double accuracy = (double)exact / cases.Length;
        Assert.True(accuracy >= BaselineAccuracy - MaxDrop, $"{ParserModelTag}: {accuracy:P1}, baseline {BaselineAccuracy:P1}");
    }
}
```

`QueryFilterParser` — тот же код промпта и разбора JSON, что работает в проде. При падении точности больше чем на `MaxDrop` CI падает до деплоя, а не конверсия поиска после него.

## Questions

> [!qard]- Что хранится в 4-битном весе и почему «4 бита» на деле занимают 4.5?
> Хранится целое `q` из 16 возможных значений и параметры группы: scale и иногда min или zero-point. Вес восстанавливается как `S · (q − Z)`.
> Scale общий для группы весов, потому что один outlier на весь тензор сделал бы шаг слишком грубым для остальных. У GGUF `Q4_K` каждый блок из 32 весов несёт 6-битные scale и min, и итог — 4.5 bpw.
> Trade-off: группа меньше — точнее, но дороже по битам. Реальный файл `Q4_K_M` ещё тяжелее, около 4.9 bpw для Llama 3.1 8B.

> [!qard]- Чем GPTQ отличается от AWQ, и зачем обоим calibration data?
> GPTQ квантует слой столбец за столбцом и подправляет оставшиеся столбцы, компенсируя ошибку, по приближённой информации второго порядка. AWQ находит 1% важных каналов по активациям и масштабирует их перед округлением.
> Калибровочный набор даёт реальные активации: по ним метод решает, как квантовать каждый слой. AWQ без reconstruction меньше рискует переобучиться на этот набор.
> Набор берут похожим на продовые данные. Оба метода — PTQ: модель не дообучают.

> [!qard]- Q4\_K\_M, Q5\_K\_M или Q8\_0: как выбрать GGUF под конкретную видеокарту?
> Берут самый крупный квант, который помещается в VRAM вместе с KV cache для нужного контекста. Ориентиры: `Q4_K` 4.5, `Q5_K` 5.5, `Q6_K` 6.5625 bpw; `Q8_0` — legacy RTN-тип.
> Не помещается — частичный offload через `-ngl`, и скорость нужно измерить. Для малой битности imatrix уменьшает потерю качества.
> Затем закрепляют точный тег или файл и прогоняют task eval: квант — другая модель.

> [!qard]- Как измерить потерю качества после квантования, и почему perplexity недостаточно?
> Perplexity — среднее по тексту. Она почти не реагирует на редкие подмены токенов, которые ломают JSON или tool call.
> Лучше сравнить с исходной моделью: KL divergence и «Same top p» в `llama-perplexity`, через сохранённые logits full-precision модели.
> Решает task eval на golden set и на том самом файле, который уходит в прод. При равной памяти 4 бита с большей моделью обычно выгоднее, но 4 бита часто отвечают иначе, чем 8 бит или bf16, и проверять это нужно на своей задаче.

> [!qard]- Что даёт квантование KV cache, чем оно отличается от квантования весов и чем за него платят?
> KV cache растёт с каждым токеном. В 8 битах он вдвое меньше: для Llama 3 8B это 64 KiB вместо 128 KiB на токен. Значит, больше контекста или параллельных последовательностей в той же памяти.
> Это отдельная ручка: `--kv-cache-dtype fp8` в vLLM, `-ctk/-ctv` в llama.cpp, `OLLAMA_KV_CACHE_TYPE` в Ollama. Квантованный V-кэш в llama.cpp и любой квантованный кэш в Ollama требуют Flash Attention.
> Цена — качество. Для `q4_0` Ollama предупреждает о заметных потерях на длинном контексте, поэтому eval прогоняют на длинных входах.

## Related

- [[Model Adaptation and Self-Hosting]] — хаб: что такое квантование, правило видеопамяти, локальные runtimes
- [[Fine-Tuning]] — QLoRA и NF4 на стороне обучения
- [[LLM Serving]] — vLLM, PagedAttention, throughput
- [[How LLMs Work]] — KV cache, prefill и decode
- [[LLM Evaluation]] — golden set и методика eval
- [[pgvector Indexes]] — квантование векторов, а не весов модели

## References

- ggml, [ggml-common.h (block\_q4\_K)](https://github.com/ggml-org/llama.cpp/blob/master/ggml/src/ggml-common.h)
- Hugging Face Transformers, [Quantization concepts](https://huggingface.co/docs/transformers/quantization/concept_guide) and [Overview](https://huggingface.co/docs/transformers/quantization/overview)
- Hugging Face Transformers, [Optimizing LLMs for speed and memory](https://huggingface.co/docs/transformers/llm_tutorial_optimization)
- Frantar et al., [GPTQ: Accurate Post-Training Quantization for Generative Pre-trained Transformers](https://arxiv.org/abs/2210.17323) (2022)
- Lin et al., [AWQ: Activation-aware Weight Quantization for LLM Compression and Acceleration](https://arxiv.org/abs/2306.00978) (2023)
- Dettmers, Zettlemoyer, [The case for 4-bit precision: k-bit Inference Scaling Laws](https://arxiv.org/abs/2212.09720) (2022)
- Hugging Face Hub, [GGUF](https://huggingface.co/docs/hub/gguf)
- llama.cpp, [quantize](https://github.com/ggml-org/llama.cpp/blob/master/tools/quantize/README.md), [imatrix](https://github.com/ggml-org/llama.cpp/blob/master/tools/imatrix/README.md), [perplexity](https://github.com/ggml-org/llama.cpp/blob/master/tools/perplexity/README.md), [server](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)
- vLLM, [`vllm serve` CLI](https://docs.vllm.ai/en/latest/cli/serve/), [Quantized KV Cache](https://docs.vllm.ai/en/latest/features/quantization/quantized_kvcache/), [LLM Compressor INT4](https://docs.vllm.ai/en/latest/features/quantization/llm_compressor/int4/), [FP8](https://docs.vllm.ai/en/latest/features/quantization/llm_compressor/fp8/)
- Ollama, [FAQ: K/V cache quantization](https://github.com/ollama/ollama/blob/main/docs/faq.mdx)
- Microsoft Learn, [IChatClient](https://learn.microsoft.com/en-us/dotnet/ai/ichatclient)
