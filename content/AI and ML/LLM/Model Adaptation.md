---
publish: true
title: Model Adaptation
created: 2026-12-07
modified: 2026-12-14T16:30:47.313Z
published: 2026-12-14T16:30:47.313Z
tags:
  - llm
  - ai-engineering
  - fine-tuning
  - self-hosting
summary: "Prompting, RAG или fine-tuning; LoRA, лицензии open-weight моделей, квантование, vLLM и локальные runtimes в .NET: когда менять саму модель и когда запускать её у себя."
status: done
order: 19
prereqs:
  - "[[Prompt Engineering]]"
  - "[[RAG]]"
---

> [!summary]
> Поведение LLM меняют тремя способами: промптом, RAG и fine-tuning. Пробуют их в этом порядке, и каждый шаг оправдывают цифры eval.
> Свою модель можно дёшево дообучить (LoRA), сжать квантованием и запустить у себя (Ollama, vLLM), но сначала читают её лицензию.

## Prompting vs RAG vs Fine-Tuning

Модель не знает наш каталог туров и путает формат ответа. Дообучать её или подключать RAG?

- `Prompting` — инструкции и примеры в запросе. Модель не меняется.
- `RAG` — код находит нужный контент и кладёт его в промпт. Меняется контекст, а не модель ([[RAG]]).
- `Fine-tuning` — дообучение на ваших примерах. Оно меняет веса модели ([[LLM Internals]]).

Правило OpenAI: RAG чинит то, что модель знает, а fine-tuning — то, как она себя ведёт.

Порядок попыток: сначала лучший промпт и eval set ([[LLM Evaluation]]), потом RAG для фактов, fine-tuning последним.

| | Prompting | RAG | Fine-tuning |
|---|---|---|---|
| Что меняется | текст запроса | контекст | веса |
| Цена обновления | правка промпта | переиндексация | новое обучение |
| Свежесть фактов | что в промпте | на момент запроса | на момент обучения |

Цены и даты туров меняются, поэтому факты приходят через RAG, а формат фильтров задают промпт и JSON schema ([[Prompt Engineering]]). Дообученная модель заморозила бы в весах вчерашний каталог.

## Fine-Tuning

`Supervised fine-tuning` (SFT) — обучение на парах «вход → идеальный ответ». Окупается для стабильного формата или тона, узкой задачи, короткого промпта и когда маленькая модель должна догнать большую.

Не окупается для фактов. По Gekhman et al. (2024), модель плохо усваивает новые факты через fine-tuning, а такие примеры повышают склонность к галлюцинациям.

Что должно быть готово до старта:

1. **Eval set и базовая линия на лучшем промпте.** Без неё результат не с чем сравнить.
2. **Достаточно примеров.** OpenAI советует начинать с 50 хорошо сделанных.
3. **Отложенные данные.** Train, validation и test раздельно; чекпоинт выбирают по eval, а не по training loss.
4. **План переобучения.** Дообученная модель живёт, пока жива её база.

OpenAI сворачивает свою платформу fine-tuning; SFT, DPO и RFT есть, например, в Microsoft Foundry. Датасет и гиперпараметры — в [[Fine-Tuning]].

`Distillation` — большая модель (teacher) учит маленькую: её ответы становятся датасетом. Сначала читают условия провайдера: OpenAI и Anthropic запрещают учить на своих ответах конкурирующие модели.

### LoRA and QLoRA

`LoRA` замораживает веса и добавляет в каждый слой пару маленьких обучаемых матриц, чьё произведение — поправка к весам. На GPT-3 175B это в 10 000 раз меньше обучаемых параметров. Поправку можно влить в веса, и задержки при inference нет. Качество в статье — на уровне full fine-tuning, но это результат на её моделях, а не гарантия для любой задачи. Обучают обычно через Hugging Face PEFT.

Адаптер — маленький файл, поэтому схема «одна база, много адаптеров». Адаптер работает только со своей базой.

`QLoRA` хранит замороженную базу в 4 битах и учит LoRA поверх. Модель на 65B так дообучили на одной видеокарте с 48 ГБ.

## Open-Weight Models and Licensing

Llama можно скачать бесплатно. Значит, её можно взять в продукт без юриста?

`Open-weight` — веса можно скачать, но код и данные обучения могут быть закрыты. Это не open source: по позиции OSI лицензия Llama ограничивает пользователей и области применения.

Лицензию читают у конкретного релиза. Qwen3-8B, Mistral-7B-Instruct-v0.3 и Gemma 4 — Apache 2.0.

Llama Community License требует отдельной лицензии от Meta при больше чем 700M MAU. Ещё она требует префикс «Llama» в имени модели, дообученной на Llama или её выходах, если модель распространяют или открывают к ней доступ. Учить на выходах Llama лицензия не запрещает.

Модели берут на Hugging Face Hub: model card показывает лицензию, размер и контекст. Доступ к gated-модели автор может отозвать даже после одобрения.

## Quantization

Модель на 8B в FP16 весит ≈16 ГБ и не влезает в видеокарту ноутбука. Как запустить её локально?

`Quantization` — хранение каждого веса в меньшем числе бит: 16 → 8 → 4. Файл и видеопамять уменьшаются, качество немного падает.

В файле лежит маленькое целое на каждый вес и общий `scale` на группу весов. Перед умножением runtime восстанавливает из них приближённое число. Группы нужны из-за выбросов: один большой вес растянул бы шаг для всего тензора. Поэтому «4 бита» на деле стоят больше: GGUF `Q4_K` ≈ 4.5 бита на вес.

Правило: ≈2 ГБ на миллиард параметров в FP16, вдвое меньше в int8, чуть больше четверти в 4 битах; сверху KV cache.

- **GGUF** — один файл для llama.cpp и Ollama.
- **GPTQ, AWQ** — форматы для GPU-серверов (vLLM). Через модель прогоняют небольшой calibration set и по реальным активациям решают, как квантовать каждый слой; AWQ защищает ≈1% самых важных весов. Модель при этом не дообучается.

Как выбрать GGUF-файл: самый крупный квант, который помещается в VRAM вместе с KV cache для вашего контекста. В Ollama фиксируют точный тег кванта (`llama3.1:8b-instruct-q4_K_M`), а не `latest`.

Квантованная модель не обязательно быстрее: восстановление весов добавляет работу каждому умножению. Выигрыш бывает при decode, который в основном читает веса из памяти.

При равной памяти большая модель в 4 битах обычно лучше меньшей в 8 (Dettmers, Zettlemoyer).

KV cache квантуют отдельно от весов (`--kv-cache-dtype fp8` в vLLM); 8 бит почти без потерь, 4 бита могут терять на длинном контексте.

Квантованная модель — другая модель для eval. Perplexity — среднее по тексту и прячет редкие подмены токенов, которые ломают JSON. Сменили квант — прогоните task eval.

## Model Serving

Почему один запрос к своей модели почти не нагружает GPU?

Decode пишет один токен за шаг и каждый раз читает все веса. Batching обслуживает одним чтением много последовательностей.

- **Continuous batching.** Scheduler vLLM пересобирает batch на каждом шаге: закончившийся ответ уходит, ждущий запрос занимает его место. Static batching держал бы место до конца самого длинного ответа.
- **PagedAttention.** KV cache хранится блоками, как виртуальная память ОС. У запроса есть таблица блоков, память теряется только в последнем блоке. Общий префикс промпта переиспользуется, и повторный prefill пропускается.
- **Throughput vs latency.** Больше последовательностей в шаге — больше токенов в секунду на сервер, но каждому пользователю шаг длится дольше. Под нагрузкой ещё и растёт очередь, а с ней TTFT. Чат и ночные batch-задачи разводят по разным deployments.
- **Chunked prefill.** Prefill длинного промпта режется на куски и смешивается с decode, чтобы ответы остальных пользователей не замирали.
- **Preemption.** Блоки кончились: vLLM вытесняет запрос и пересчитывает его KV cache позже. Ошибки нет, растёт задержка.
- **Multi-LoRA.** Одна база в памяти, адаптер выбирается полем `model` в запросе.

Сколько запросов влезет, решает KV cache, а не веса. У Llama 3 8B один запрос на 8K токенов держит ≈1 GiB KV cache. При старте vLLM пишет в лог `Maximum concurrency` — сколько запросов полной длины влезет. Главный рычаг — `--max-model-len`, иначе берётся весь контекст модели.

Если запросов влезает мало: ограничить `max_model_len` и `max_num_seqs`, квантовать KV cache в FP8, взять квантованные веса или добавить GPU через `--tensor-parallel-size`. Планируют по p95 длины контекста, а не по среднему.

## Local Runtimes and .NET

| Runtime | Для чего | Формат |
|---|---|---|
| Ollama | ноутбук разработчика | GGUF |
| llama.cpp | сам движок | GGUF |
| vLLM | GPU-сервер в проде | AWQ, GPTQ и другие |

Ollama построен на llama.cpp. Все три дают OpenAI-совместимый API: тот же клиентский код работает с облаком, шлюзом и локальной моделью, меняются только endpoint и имя модели. В .NET сервис зависит от `IChatClient` ([[LLM Fundamentals]]). Для Ollama это `OllamaApiClient` из OllamaSharp; старый `Microsoft.Extensions.AI.Ollama` deprecated.

```csharp
IChatClient inner = builder.Environment.IsDevelopment()
    ? new OllamaApiClient(new Uri(llm["Endpoint"]!), llm["Model"]!) // локальная модель
    : new OpenAIClient(new ApiKeyCredential(llm["ApiKey"]!),
            new OpenAIClientOptions { Endpoint = new Uri(llm["Endpoint"]!) })
        .GetChatClient(llm["Model"]!).AsIChatClient();               // облако через шлюз

builder.Services.AddChatClient(inner); // код поиска не знает, кто за IChatClient
```

Справится ли маленькая модель с tools, показывает только eval.

## Self-Hosting vs API

Модель поднимают у себя, когда данные не должны покидать периметр ([[LLM Security]]), нужен offline, нагрузка высокая и ровная, или нужна дообученная open-weight модель, которую провайдер не хостит.

API берёт плату за токены. Свой сервер стоит денег за каждый час GPU, даже без трафика, плюс масштабирование, обновления, eval и дежурства. AI-поиск стоит ≈\$0.001 ([[LLM Fundamentals]]), 100 000 поисков в месяц — около \$100. При малом трафике API почти всегда дешевле.

| Ситуация | Выбор |
|---|---|
| Низкий или неровный трафик, данные можно отдавать провайдеру | API |
| Нужна open-weight или дообученная модель, но без своих GPU | managed open-weight модель в облаке (Foundry, Bedrock) |
| Данные нельзя выносить, высокая ровная нагрузка, есть команда для GPU | свой сервер на vLLM |

## Pitfalls & Trade-offs

1. **Fine-tuning ради фактов.** Каталог вшили в веса, цена изменилась, модель уверенно называет старую. Факты — в RAG.
2. **Fine-tuning без промпта и eval.** Итог не с чем сравнить.
3. **В dev и в проде разные модели.** Тесты зелёные на 4-битной локальной модели, а прод на облачной. Выигрыш: бесплатная offline-разработка. Цена: вторая модель, которую тоже гоняют через eval.
4. **«Open weights» прочитали как «можно всё».** Производную от Llama выложили без префикса «Llama».
5. **GPU считают только по весам.** «8B в bf16 — 16 ГБ, карты на 24 ГБ хватит». Под KV cache остаётся несколько гигабайт, а запрос на 8K — 1 GiB, так что параллельных чатов единицы.
6. **Throughput-настройка на интерактивном endpoint.** Большой `max_num_seqs` даёт красивые токены в секунду, а каждый пользователь ждёт дольше. Выигрыш: дешевле токен. Цена: медленный чат.
7. **Сменили квант без eval.** Perplexity почти не сдвинулась, а доля верных JSON-фильтров упала. Фиксируйте тег кванта и гоняйте task eval.
8. **Свой сервер ради экономии при малом трафике.** Выигрыш: контроль над данными. Цена: оплачиваемый простой GPU и дежурства.

## In Production

Сценарий, а не замер: чат-агента перевели на локальную модель в Ollama. На длинных диалогах агент перестаёт вызывать tools, а ошибок нет.

Причина: промпт, схемы tools и история не влезают в контекст Ollama по умолчанию (он зависит от версии и VRAM). Ollama молча выбрасывает самые старые сообщения, пока промпт не влезет; system message и последнее сообщение остаются. Ошибки нет, видно только в Debug-логе Ollama.

```csharp
// ❌ BAD: контекст по умолчанию, старые сообщения выпадают без ошибки
var response = await chat.GetResponseAsync(history, options, ct);
```

```csharp
// ✅ GOOD: сервер запущен с OLLAMA_CONTEXT_LENGTH=64000, код замечает промпт у предела
const int ContextLength = 64_000;
var response = await chat.GetResponseAsync(history, options, ct);
if (response.Usage?.InputTokenCount is long tokens && tokens >= ContextLength * 9 / 10)
    logger.LogWarning("Prompt {Tokens} tokens is near context {ContextLength}", tokens, ContextLength);
```

Через `/v1` контекст не задать; его задают переменной сервера, `num_ctx` в native API или Modelfile. Фактический контекст показывает `ollama ps`.

Цена: больший контекст — больший KV cache. Если модель перестала влезать в GPU, часть уйдёт на CPU и ответы замедлятся.

## Questions

> [!qard]- Prompting, RAG или fine-tuning: как выбрать и в каком порядке пробовать?
> Промпт с eval set, потом RAG, fine-tuning последним; каждый шаг оправдывают цифры eval.
> RAG даёт знания на момент запроса. Fine-tuning меняет веса и чинит поведение: формат, тон, узкую задачу.
> Fine-tuning стоит обучения, хостинга и переобучения при смене базы, а факты через него не выучить.

> [!qard]- Что такое LoRA и QLoRA и почему они дешевле full fine-tuning?
> LoRA замораживает веса и учит в каждом слое две маленькие матрицы, чьё произведение — поправка. На GPT-3 175B это в 10 000 раз меньше обучаемых параметров.
> QLoRA хранит базу в 4 битах: 65B дообучили на одной видеокарте с 48 ГБ.
> На одной базе можно держать много адаптеров, но адаптер работает только со своей базой.

> [!qard]- Что такое квантование и сколько видеопамяти нужно модели на 8B?
> Веса хранят в меньшем числе бит с общим scale на группу. 8B: ≈16 ГБ в FP16, ≈8 в int8, чуть больше 4 в 4 битах, плюс KV cache.
> Выигрыш гарантирован по памяти, а не по скорости.
> Квантованная модель отвечает иначе, поэтому task eval прогоняют заново; perplexity для этого слабый гейт.

> [!qard]- Как vLLM держит много запросов на одном GPU?
> Continuous batching пересобирает batch на каждом шаге decode. PagedAttention хранит KV cache блоками и почти не теряет память.
> Сколько запросов влезет, решает KV cache: у 8B-модели запрос на 8K занимает около 1 GiB. Число влезающих запросов vLLM пишет в лог при старте.
> Цена большого batch: throughput растёт, а каждый пользователь ждёт токены дольше.

> [!qard]- Как подключить локальную модель к .NET-сервису и что сломается при переходе с облачной?
> Через `IChatClient`: для Ollama это `OllamaApiClient` из OllamaSharp. Конфиг выбирает клиента, код поиска не меняется.
> Ломается поведение, а не API. Маленькая модель хуже держит tools и JSON, а контекст по умолчанию может оказаться мал, и старые сообщения выпадают без ошибки.
> Контекст задают явно, следят за `InputTokenCount` и гоняют eval на той модели, которая реально работает.

> [!qard]- Когда self-hosting выгоднее API и что команда берёт на себя?
> Когда данные нельзя выносить, нужен offline или нагрузка высокая и ровная. API платит за токены, свой сервер — за часы GPU независимо от трафика.
> Команда берёт GPU, обновления, eval каждой модели, safety, дежурства и лицензию релиза. Средний вариант — open-weight модель в облаке.

## Related

- [[LLM Fundamentals]] — токены, стоимость, `IChatClient` и gateway.
- [[LLM Internals]] — веса, KV cache, prefill и decode.
- [[Fine-Tuning]] — датасет, гиперпараметры, DPO и RFT, оценка дообученной модели.
- [[RAG]] — как подавать факты в контекст.
- [[Prompt Engineering]] — few-shot и JSON schema.
- [[LLM Evaluation]] — eval, который решает каждый шаг.
- [[LLM Operations]] — стоимость и деградация.
- [[LLM Security]] — данные за пределами периметра.
- [[Vector Search]] — локальные embedding-модели.

## References

- OpenAI — Optimizing LLM accuracy: https://developers.openai.com/api/docs/guides/optimizing-llm-accuracy
- OpenAI — Model optimization: https://developers.openai.com/api/docs/guides/model-optimization
- OpenAI — Supervised fine-tuning: https://developers.openai.com/api/docs/guides/supervised-fine-tuning
- OpenAI — Distillation: https://developers.openai.com/api/docs/guides/distillation
- OpenAI — Deprecations: https://developers.openai.com/api/docs/deprecations
- OpenAI — Terms of Use: https://openai.com/policies/row-terms-of-use/
- Anthropic — Commercial Terms: https://www.anthropic.com/legal/commercial-terms
- Microsoft Learn — Foundry fine-tuning overview: https://learn.microsoft.com/en-us/azure/foundry/fine-tuning/overview
- Microsoft Learn — Microsoft.Extensions.AI: https://learn.microsoft.com/en-us/dotnet/ai/microsoft-extensions-ai
- NuGet — Microsoft.Extensions.AI.Ollama: https://www.nuget.org/packages/Microsoft.Extensions.AI.Ollama
- OllamaSharp: https://github.com/awaescher/OllamaSharp
- Amazon Bedrock — Models at a glance: https://docs.aws.amazon.com/bedrock/latest/userguide/model-cards.html
- Gekhman et al., 2024 — Does Fine-Tuning LLMs on New Knowledge Encourage Hallucinations?: https://arxiv.org/abs/2405.05904
- Hu et al., 2021 — LoRA: https://arxiv.org/abs/2106.09685
- Dettmers et al., 2023 — QLoRA: https://arxiv.org/abs/2305.14314
- Dettmers, Zettlemoyer, 2022 — The case for 4-bit precision: https://arxiv.org/abs/2212.09720
- Meta — Llama 3.3 Community License: https://dev.meta.ai/llama/llama3\_3/license
- Google — Gemma 4 under Apache 2.0: https://opensource.googleblog.com/2026/03/gemma-4-expanding-the-gemmaverse-with-apache-20.html
- Hugging Face — Mistral-7B-Instruct-v0.3: https://huggingface.co/mistralai/Mistral-7B-Instruct-v0.3
- Hugging Face — Qwen3-8B: https://huggingface.co/Qwen/Qwen3-8B
- OSI — Meta's Llama license is still not Open Source: https://opensource.org/blog/metas-llama-license-is-still-not-open-source
- Hugging Face — Optimizing LLMs for speed and memory: https://huggingface.co/docs/transformers/llm\_tutorial\_optimization
- Hugging Face — GGUF: https://huggingface.co/docs/hub/gguf
- Frantar et al., 2022 — GPTQ: https://arxiv.org/abs/2210.17323
- Lin et al., 2023 — AWQ: https://arxiv.org/abs/2306.00978
- Yu et al., 2022 — Orca (OSDI 2022): https://www.usenix.org/conference/osdi22/presentation/yu
- Kwon et al., 2023 — PagedAttention: https://arxiv.org/abs/2309.06180
- vLLM — Optimization and tuning: https://docs.vllm.ai/en/latest/configuration/optimization/
- vLLM — Automatic prefix caching: https://docs.vllm.ai/en/latest/features/automatic\_prefix\_caching/
- vLLM — LoRA adapters: https://docs.vllm.ai/en/latest/features/lora/
- Ollama — FAQ: https://docs.ollama.com/faq
- Ollama — Context length: https://docs.ollama.com/context-length
- Ollama — server/prompt.go: https://github.com/ollama/ollama/blob/main/server/prompt.go
- llama.cpp — llama-server README: https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md
