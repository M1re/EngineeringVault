---
publish: true
title: LLM Internals
created: 2026-12-07
modified: 2026-12-08T14:13:58.356Z
published: 2026-12-08T14:13:58.356Z
tags:
  - llm
  - llm-inference
  - llm-latency
summary: "Что происходит внутри LLM между промптом и ответом: next-token loop, attention, prefill и decode, KV cache и prompt caching, и как из этого следуют задержка, цена и поведение на длинном контексте."
status: done
order: 3
prereqs:
  - "[[LLM Fundamentals]]"
  - "[[Tokenization]]"
---

> [!summary]
> LLM пишет ответ по одному токену: каждый токен — отдельный проход через модель, которая через attention смотрит на все токены перед ним.
> Отсюда две фазы запроса: prefill читает промпт параллельно и задаёт время до первого токена, decode пишет ответ последовательно и задаёт всё остальное.
> Эта картина объясняет, почему лишний токен ответа стоит больше времени, чем лишний токен промпта, куда уходит память GPU и почему порядок частей промпта влияет на цену.

## Next-Token Prediction

Что происходит между отправкой промпта и первым словом ответа?

LLM — autoregressive модель: она предсказывает следующий токен по всем токенам перед ним. Один шаг цикла:

1. Промпт режется на токены ([[Tokenization]]).
2. Каждый токен превращается в вектор чисел (embedding).
3. Векторы проходят через стопку слоёв Transformer. Каждый слой уточняет вектор токена с учётом других токенов.
4. На выходе — вероятность для каждого токена словаря.
5. Sampling выбирает один токен ([[Sampling]]).
6. Токен дописывается ко входу, и шаг повторяется до стоп-токена или лимита.

Архитектура пришла из статьи «Attention Is All You Need» (2017). Исходная модель была encoder-decoder для перевода. Chat-модели только продолжают текст; такую схему называют decoder-only.

Между вызовами модель ничего не хранит. «Память» чата — это история, которую клиент заново шлёт в каждом запросе ([[LLM Fundamentals]]).

## Attention

Почему каждый лишний документ в промпте делает ответ медленнее, даже если модель его не использует?

`Self-attention` — шаг в каждом слое, где токен находит важные для него токены и подмешивает их информацию в свой вектор. В фразе «тур по Риму, он длится 3 дня» токен «он» должен найти «тур».

- Для каждого токена слой строит три вектора: query («что я ищу»), key («что во мне есть»), value («что я отдам»).
- Query токена сравнивается с key каждого предыдущего токена. Softmax превращает оценки в веса.
- Новый вектор токена — сумма values с этими весами.

`Causal mask` закрывает токену все позиции после него. Поэтому модель пишет слева направо, и новый токен не меняет то, что уже посчитано для старых. `Multi-head attention`: несколько attention heads работают параллельно, у каждой свои проекции Q, K и V.

Цена: каждый токен сравнивается с каждым, это квадратично от длины. Промпт вдвое длиннее — работы attention вчетверо больше. Эта работа выполняется до первого токена ответа, над каждым документом в промпте, пригодится он или нет.

## Long Context

Модель принимает 200K токенов — почему она всё равно «не видит» факт из середины?

Attention сама не знает порядка токенов, его сообщает позиционная информация. Llama использует RoPE (rotary position embeddings): оценка attention между двумя токенами зависит от расстояния между ними.

Заявленное окно — сколько токенов модель принимает, а не обещание одинаково хорошо использовать каждую часть. «Lost in the Middle» (Liu et al., 2023): качество выше, когда нужный факт в начале или конце контекста, и заметно падает, когда он в середине. Причину статья не называет.

Два правила:

1. Длинные документы — в начало промпта, вопрос — в конец. По тестам Anthropic это улучшало качество до 30% на входах из нескольких документов.
2. Отправляйте только нужное ([[RAG]]). В учебном проекте rerank получает не весь каталог туров, а верхних кандидатов после поиска.

## Prefill and Decode

Почему первый токен приходит через секунду, а дальше текст льётся быстро и ровно?

У каждого запроса две фазы с разным узким местом.

| Фаза | Что делает | Упирается в | Метрика | Что ускоряет |
|---|---|---|---|---|
| Prefill | читает весь промпт за один проход, параллельно | вычисления GPU | TTFT (time to first token) | меньше input, prompt caching |
| Decode | пишет токены по одному | пропускную способность памяти GPU | ITL (время между токенами) | меньше output и reasoning |

В decode на каждом шаге GPU читает из памяти все веса модели и сохранённые keys и values, а считать нужно мало. Поэтому фаза упирается в память.

Полное время ≈ TTFT + ITL × число output-токенов. Лишний output-токен обычно стоит больше времени, чем лишний input-токен: он — отдельный последовательный шаг, а промпт prefill читает параллельно. Это вывод из механизма, а не цифра вендора.

Reasoning-токены генерирует тот же decode. Поэтому меньше reasoning — быстрее ответ: в учебном проекте rerank с reasoning None отвечал за 1.6 s, с Low — за 2.9 s.

Streaming не ускоряет decode. Человек начинает читать после TTFT, но ответ заканчивается тогда же. Парсеру JSON нужен ответ целиком, ему streaming ничего не даёт.

```csharp
// Тело метода сервиса чата: chat — IChatClient, messages — история диалога
var sw = System.Diagnostics.Stopwatch.StartNew();
TimeSpan? ttft = null;

await foreach (var update in chat.GetStreamingResponseAsync(messages, options, ct))
{
    if (string.IsNullOrEmpty(update.Text))
        continue;

    // первый видимый текст: ≈ конец prefill + сеть и очередь провайдера
    ttft ??= sw.Elapsed;
}

// total − TTFT — это decode
logger.LogInformation("Tour chat: TTFT {TtftMs} ms, total {TotalMs} ms",
    ttft?.TotalMilliseconds, sw.Elapsed.TotalMilliseconds);
```

## KV Cache

Почему генерация не замедляется квадратично с каждым токеном, и куда уходит память GPU?

Без кэша каждый шаг decode заново считал бы keys и values для всего префикса. `KV cache` хранит их:

1. Prefill считает K и V для всех токенов промпта и кладёт в кэш.
2. На шаге decode модель считает K и V только для нового токена и дописывает их в кэш.
3. Query нового токена сравнивается со всеми keys из кэша.

Старые K и V можно переиспользовать благодаря causal mask: обработанный токен не меняется.

Цена — память, которая растёт линейно с длиной. Для Llama 3 8B в 16 битах это около 1 GiB на последовательность в 8K токенов. Сто параллельных диалогов такой длины — 100 GiB одного кэша, без весов модели.

Две оптимизации:

- `GQA` (grouped-query attention): группа query heads делит одну пару K/V heads. У Llama 3 это уменьшает кэш в 4 раза.
- `PagedAttention` (vLLM): кэш хранится блоками, как страницы виртуальной памяти, почти без потерь на фрагментации.

На своём GPU длинные запросы вытесняют параллельные, и throughput падает. Расчёт железа для self-hosting начинается с KV cache: [[Model Adaptation]].

## Prompt Caching

Почему длинный system prompt можно оплачивать в разы дешевле — и почему кэш вдруг перестаёт срабатывать?

Prompt caching — это KV cache, сохранённый у провайдера между запросами. Если новый запрос начинается с уже обработанного префикса, prefill этой части не повторяется:

- меньше TTFT;
- закэшированные input-токены дешевле (у Anthropic чтение — обычно 0.1× цены input, у части новых моделей ещё дешевле);
- ответ тот же.

Главное правило — точное совпадение префикса. Один изменённый токен в начале делает непригодным всё, что после него. Попадание не гарантировано даже с правильным префиксом.

Отсюда порядок: сначала статичное (tools, system prompt, правила, примеры), в конце изменчивое (дата, данные пользователя, результаты поиска, вопрос).

| | OpenAI | Anthropic |
|---|---|---|
| Включение | автоматически | breakpoints `cache_control` |
| Минимум | 1 024 токена (GPT-5.6+) | от 512 до 4 096 токенов по модели; короче — без кэша и без ошибки |
| Запись | GPT-5.6+: 1.25× (TTL 30 min) | 1.25× (TTL 5 min), 2× (TTL 1 h) |

В .NET попадание видно в `UsageDetails.CachedInputTokenCount`. Тип `long?`: адаптер провайдера может его не заполнить, проверьте по логам.

```csharp
// ❌ BAD: меняется каждую минуту → префикс другой → кэш не срабатывает
var badSystem = $"Сегодня {DateTime.UtcNow:yyyy-MM-dd HH:mm}. {StaticInstructions}";
List<ChatMessage> bad =
    [new ChatMessage(ChatRole.System, badSystem), .. history, new ChatMessage(ChatRole.User, question)];

// ✅ GOOD: неизменное сначала, изменчивое в конце
List<ChatMessage> good =
[
    new ChatMessage(ChatRole.System, StaticInstructions), // неизменный префикс
    .. history,
    new ChatMessage(ChatRole.User, $"Сегодня {DateTime.UtcNow:yyyy-MM-dd}. {question}"),
];
```

Кэш готовых ответов (exact и semantic cache) — другой слой, см. [[LLM Operations]].

## Pitfalls & Trade-offs

1. **Изменчивые данные в начале промпта.** Время или имя пользователя в первой строке system prompt — каждый запрос промахивается мимо кэша. Статичное в начало, изменчивое в конец.
2. **Оптимизация не той фазы.** Промпт сократили на треть, а задержка почти не сдвинулась: время уходило на длинный ответ или reasoning. Сначала замерьте TTFT и ITL отдельно.
3. **«Окно 1M токенов — отправим всё».** Выигрыш: простой код без поиска. Цена: поздний первый токен, больший счёт и хуже доступ к фактам в середине.
4. **Ожидание, что streaming ускорит фичу.** Он сокращает ожидание первых слов, но не общее время.
5. **Длинный TTL кэша (Anthropic, 1 h).** Выигрыш: попадания при редком трафике. Цена: запись 2× вместо 1.25×. Окупается, только если префикс возвращается в течение часа.
6. **Длинный контекст на своём GPU.** Выигрыш: большие документы в одном вызове. Цена: KV cache съедает память, параллельных запросов меньше.

## In Production

Типичный сценарий на учебном проекте, а не замеренный инцидент. Чат по экскурсионным турам на каждом ходу шлёт длинный system prompt и историю. Симптом: `CachedInputTokenCount` всегда 0, а TTFT на поздних ходах не улучшается.

Причина: system prompt начинается с текущей даты и времени. Префикс меняется каждую минуту.

Фикс — порядок из GOOD-примера выше: дата уходит в последнее user-сообщение. Результат видно в логах usage:

```csharp
var response = await chat.GetResponseAsync(good, options, ct);

// До фикса: Cached = 0 на каждом ходу.
// После фикса: со второго хода Cached > 0, если адаптер заполняет поле.
logger.LogInformation("Tour chat: cached {Cached} of {Input} input tokens",
    response.Usage?.CachedInputTokenCount, response.Usage?.InputTokenCount);
```

Если промпт короче минимальной длины кэширования, фикс ничего не даст: запрос молча идёт без кэша.

## Questions

> [!qard]- Как LLM генерирует ответ и что значит autoregressive?
> Модель предсказывает следующий токен по всем предыдущим, дописывает его ко входу и повторяет до стоп-токена или лимита.
> Каждый шаг — проход через слои Transformer; на выходе вероятности по словарю, sampling выбирает один токен.
> Следствие: длина ответа прямо задаёт время. Между вызовами модель ничего не помнит, историю шлёт клиент.

> [!qard]- Что такое attention и почему длинный промпт стоит времени, даже если модель его почти не использует?
> Query токена сравнивается с keys предыдущих токенов, values смешиваются с весами из softmax. Causal mask закрывает будущие токены.
> Каждый токен сравнивается с каждым — это квадратично от длины. Работа идёт в prefill, до первого токена, над всем промптом.
> Поэтому в промпт отправляют только нужное: поиск и rerank вместо всего каталога.

> [!qard]- Что такое prefill и decode, и как они связаны с TTFT?
> Prefill читает промпт параллельно, упирается в вычисления и заканчивается первым токеном (TTFT). Decode пишет по одному токену и упирается в память GPU; время между токенами — ITL.
> Каждый output-токен — отдельный шаг, поэтому лишний токен ответа обычно дороже лишнего токена промпта.
> Решают замеры: если тормозит TTFT, режут input и включают prompt caching; если decode — сокращают ответ и reasoning.

> [!qard]- Зачем нужен KV cache и чем за него платят?
> Без кэша каждый шаг decode пересчитывал бы keys и values всего префикса. С кэшем считаются только K/V нового токена.
> Платят памятью, линейной по длине: у Llama 3 8B около 1 GiB на 8K токенов.
> На своём GPU длинные контексты уменьшают число параллельных запросов; GQA и PagedAttention снижают расход.

> [!qard]- Как работает prompt caching и как построить промпт, чтобы он срабатывал?
> Провайдер хранит KV cache префикса. Если новый запрос начинается с точно такого же префикса, prefill этой части не повторяется: меньше TTFT, дешевле input, ответ тот же.
> Статичное (tools, system prompt, примеры) — в начало, изменчивое (дата, вопрос) — в конец. Есть минимальная длина и TTL.
> Компромисс: запись дороже обычного input, кэш окупается только при повторах. Попадания проверяют по cached tokens в usage.

> [!qard]- У модели окно в 1M токенов — почему не отправлять туда всё?
> Окно — сколько модель принимает, а не сколько хорошо использует: факты в середине она находит хуже.
> Каждый лишний токен удлиняет prefill, оплачивается как input, а на своём железе занимает KV cache.
> Отобранный поиском контекст обычно дешевле и точнее; длинные документы — в начало, вопрос — в конец.

## Related

- [[LLM Fundamentals]] — токены, context window, цена вызова, reasoning mode.
- [[Tokenization]] — как текст режется на токены.
- [[Sampling]] — как из вероятностей выбирается токен.
- [[RAG]] — что положить в контекст вместо всего подряд.
- [[Vector Search]] — embedding-модели для поиска.
- [[LLM Operations]] — кэши ответов, бюджеты, observability, fallback.
- [[Model Adaptation]] — свой GPU, vLLM, расчёт памяти.
- [[Prompt Engineering]] — как строить промпт и JSON-ответ.

## References

- Vaswani et al., 2017 — Attention Is All You Need: https://arxiv.org/abs/1706.03762
- Touvron et al., 2023 — LLaMA: Open and Efficient Foundation Language Models: https://arxiv.org/abs/2302.13971
- Llama Team, 2024 — The Llama 3 Herd of Models: https://arxiv.org/abs/2407.21783
- Llama 3 8B config.json (community mirror): https://huggingface.co/NousResearch/Meta-Llama-3-8B/raw/main/config.json
- Su et al., 2021 — RoFormer (RoPE): https://arxiv.org/abs/2104.09864
- Liu et al., 2023 — Lost in the Middle: https://arxiv.org/abs/2307.03172
- Ainslie et al., 2023 — GQA: https://arxiv.org/abs/2305.13245
- Kwon et al., 2023 — PagedAttention / vLLM: https://arxiv.org/abs/2309.06180
- NVIDIA — Mastering LLM Techniques: Inference Optimization: https://developer.nvidia.com/blog/mastering-llm-techniques-inference-optimization/
- NVIDIA NIM — LLM benchmarking metrics: https://docs.nvidia.com/nim/benchmarking/llm/latest/metrics.html
- Hugging Face — KV cache: https://huggingface.co/docs/transformers/kv\_cache
- Hugging Face — Cache explanation: https://huggingface.co/docs/transformers/cache\_explanation
- OpenAI — Latency optimization: https://developers.openai.com/api/docs/guides/latency-optimization
- OpenAI — Prompt caching: https://developers.openai.com/api/docs/guides/prompt-caching
- OpenAI — Reasoning models: https://developers.openai.com/api/docs/guides/reasoning
- Anthropic — Prompt caching: https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- Anthropic — Prompting best practices: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices
- OpenRouter — Prompt caching: https://openrouter.ai/docs/guides/best-practices/prompt-caching
- Microsoft Learn — IChatClient: https://learn.microsoft.com/en-us/dotnet/ai/ichatclient
- Microsoft Learn — UsageDetails.CachedInputTokenCount: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.usagedetails.cachedinputtokencount
