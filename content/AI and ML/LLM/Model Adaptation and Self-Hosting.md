---
publish: true
title: Model Adaptation and Self-Hosting
created: 2026-12-07
modified: 2026-12-07T14:44:30.952Z
published: 2026-12-07T14:44:30.952Z
tags:
  - llm
  - ai-engineering
  - fine-tuning
  - self-hosting
summary: "Prompting, RAG или fine-tuning; LoRA, квантование, лицензии open-weight моделей, локальные runtimes и .NET: когда менять саму модель и когда запускать её у себя."
status: done
---

> [!summary]
> Поведение LLM меняют тремя способами: промптом, RAG и fine-tuning. Пробуют их именно в этом порядке, и каждый следующий шаг оправдывают цифры eval.
> Свою модель можно дообучить дёшево (LoRA, QLoRA), сжать квантованием и запустить локально (Ollama, llama.cpp, vLLM), но сначала нужно прочитать её лицензию.
> Senior должен объяснить, почему fine-tuning не учит модель фактам, сколько видеопамяти нужно модели и когда свой GPU дешевле API.

## Prompting vs RAG vs Fine-Tuning

Модель не знает наш каталог туров и путает формат ответа. Дообучать её или подключать RAG?

Изменить то, что делает модель, можно тремя способами:

- `Prompting` — инструкции и примеры прямо в запросе. Модель не меняется.
- `RAG` (retrieval-augmented generation) — код находит нужный контент и добавляет его в промпт до генерации ответа. Модель не меняется, меняется контекст.
- `Fine-tuning` — дообучение на ваших примерах. Оно меняет веса модели, а не добавляет примеры в каждый промпт. Веса — числа, которые модель выучила при обучении ([[How LLMs Work]]).

OpenAI раскладывает выбор на две оси. Модели не хватает знаний — оптимизируют контекст, и растёт точность ответа. Модель отвечает непоследовательно и ломает формат — оптимизируют саму модель, и растёт стабильность поведения. Коротко: RAG чинит то, что модель знает, а fine-tuning — то, как она себя ведёт.

Порядок попыток:

1. Промпт и eval set с эталонными ответами — базовая линия для всего остального. Иногда хорошего промпта достаточно. Anthropic тоже начинает с критериев успеха и eval; сам eval — в [[LLM Evaluation]].
2. RAG, если модели не хватает фактов.
3. Fine-tuning последним. Он добавляет стоимость обучения и хостинга и не заменяет retrieval для актуальных данных.

| | Prompting | RAG | Fine-tuning |
|---|---|---|---|
| Что меняется | текст запроса | контекст запроса | веса модели |
| Что нужно для старта | промпт и eval | индекс и поиск | датасет, обучение, eval |
| Цена обновления | правка промпта | переиндексация документа | новое обучение |
| Свежесть фактов | только то, что в промпте | на момент запроса | на момент обучения |
| Ссылка на источник | нет | да, на найденный документ | нет |

Учебный проект — AI-поиск по небольшому каталогу экскурсионных туров (.NET, Microsoft.Extensions.AI, pgvector). Цены и даты туров меняются, поэтому факты приходят через RAG ([[RAG and Grounding]]), а формат фильтров решают промпт и JSON schema ([[Prompt Engineering and Structured Output]]). Проект не дообучает LLM: по его плану retrieval и промпт решают задачу. Дообученная модель заморозила бы в весах вчерашний каталог.

## Fine-Tuning

Когда fine-tuning действительно окупается, и что должно быть готово до его старта?

`Supervised fine-tuning` (SFT) — обучение на парах «вход → идеальный ответ»: веса сдвигаются так, чтобы модель отвечала как в примерах. В формате OpenAI это JSONL: одна строка — один JSON-объект с массивом `messages`. Сообщение `assistant` — это и есть ответ, которому учим модель:

```json
{"messages":[{"role":"user","content":"тур в горы в мае до 1000 евро"},{"role":"assistant","content":"{\"category\":\"mountains\",\"month\":5,\"priceCap\":1000,\"currency\":\"EUR\"}"}]}
```

Где fine-tuning окупается, по документации OpenAI и Microsoft:

- стабильный формат, тон или схема ответа;
- узкая задача: классификация, ответ в фиксированном формате, исправление провалов в следовании инструкциям;
- короткий промпт: примеры уходят в веса, а меньше input — дешевле и быстрее;
- маленькая модель на одной задаче догоняет большую.

Где не окупается: новые и меняющиеся факты. По Gekhman et al. (2024), LLM плохо усваивает новые факты через fine-tuning, а выученные примеры с новыми знаниями линейно повышают склонность к галлюцинациям.

Что должно быть готово до старта (датасет и гиперпараметры — в [[Fine-Tuning]]):

1. **Eval set и базовая линия на лучшем промпте.** OpenAI: вкладываться в fine-tuning только после eval. Без базовой линии результат не с чем сравнить.
2. **Достаточно примеров.** У OpenAI минимум 10, начинать рекомендуют с 50 хорошо сделанных, улучшения видны на 50–100.
3. **Отложенные данные.** Обучение, валидация и финальный тест раздельно; чекпоинты сравнивают на отложенных задачах, а не по training loss.
4. **План переобучения.** Когда меняются данные задачи или базовую модель выводят из эксплуатации, модель может понадобиться обучить и выкатить заново.

Доступность (на дату заметки):

- **OpenAI** сворачивает платформу fine-tuning, новым пользователям она закрыта. Существующие клиенты с доступом запускают обучение до 2026-12-15, если базовая модель не отключится раньше. Дообученная модель работает, пока жива базовая: `gpt-4.1-nano` уже отключена (2026-10-23), `gpt-4.1` и `gpt-4.1-mini` с их fine-tunes отключаются 2027-01-14.
- **Microsoft Foundry:** SFT, DPO (предпочтительный и отвергнутый ответ на один вход) и RFT (промпты плюс grader, который оценивает ответы). Например, `Llama-3.3-70B-Instruct`, `Qwen3-32B`, `gpt-oss-20b` (SFT), семейство `gpt-4.1` (SFT, DPO), `o4-mini` (RFT).
- **Amazon Bedrock:** в таблице fine-tuning единственная модель Anthropic — Claude 3 Haiku, рядом Llama 3.x Instruct. Актуальность проверяйте.

### Distillation

`Distillation` — большая модель (teacher) учит маленькую (student). Hinton et al. (2015) так сжимали знания ансамбля моделей в одну. В LLM-практике собирают ответы большой модели и дообучают на них маленькую: так описывают путь OpenAI (датасет, обучение, затем eval) и Foundry (SFT-данные от teacher-модели).

Что было бы, если учебный проект сохранял пары «запрос → JSON фильтров» от облачной модели? На них можно дообучить маленькую модель только для разбора запросов.

Сначала читают условия провайдера teacher. OpenAI запрещает использовать Output для разработки моделей, конкурирующих с OpenAI. Anthropic запрещает обучать на своём сервисе конкурирующие AI-модели без явного разрешения. Конкурирует ли ваш разборщик запросов, решает юрист.

## LoRA and QLoRA

Как дообучить модель на 8 миллиардов параметров на одной видеокарте?

Параметр — одно выученное число в весах, у модели на 8B их 8 миллиардов. `Full fine-tuning` обновляет все параметры: нужна память под веса, градиенты и состояние оптимизатора, а на каждую задачу хранится полная копия модели.

`LoRA` (Low-Rank Adaptation, Hu et al., 2021) замораживает исходные веса и добавляет в каждый слой Transformer пару маленьких обучаемых матриц. Их произведение — поправка к замороженной матрице: `W' = W + B·A`. Внутренний размер `B` и `A` (rank) мал, поэтому обучаемых чисел на порядки меньше, чем в `W`.

Цифры статьи для GPT-3 175B против full fine-tuning с Adam: обучаемых параметров в 10 000 раз меньше, видеопамяти в 3 раза меньше. Поправку `B·A` можно влить в `W`, поэтому, в отличие от adapter-слоёв, задержки при inference нет. Качество — на уровне full fine-tuning или выше на RoBERTa, DeBERTa, GPT-2 и GPT-3; это результат на моделях статьи, а не гарантия для любой задачи.

Обученный адаптер — маленький файл, отсюда схема «одна база, много адаптеров». vLLM обслуживает несколько LoRA-адаптеров на одной базе, а запрос выбирает адаптер через параметр `model` (подробнее в [[LLM Serving]]). Адаптер привязан к своей базе: с другой моделью он не работает, даже с похожим именем.

`QLoRA` (Dettmers et al., 2023) хранит замороженную базу в 4 битах и пропускает градиенты через неё в LoRA-адаптеры. Модель на 65B так дообучили на одной видеокарте с 48 ГБ без потери качества относительно 16-битного fine-tuning. Модель на 8B в 8 раз меньше, так что одна видеокарта для неё — рабочий вариант.

Приёмы QLoRA: тип 4-bit NormalFloat (NF4), double quantization (квантование самих констант квантования) и paged optimizers против пиков памяти. Обучают LoRA и QLoRA обычно через библиотеку Hugging Face PEFT: она обучает малое число дополнительных параметров с качеством, сравнимым с full fine-tuning.

## Open-Weight Models and Licensing

Llama можно скачать бесплатно. Значит, её можно взять в коммерческий продукт без юриста?

`Open-weight` модель — модель, чьи веса можно скачать. Код обучения и данные при этом могут быть закрыты.

Open weights — не open source. OSI Open Source AI Definition 1.0 требует четыре свободы (использовать для любой цели без разрешения, изучать, менять, распространять) и подробные сведения о данных обучения. По позиции OSI лицензия Llama не open source: она дискриминирует пользователей и ограничивает области применения.

Лицензия решает, можно ли коммерческое использование, есть ли порог по пользователям, что делать с выходами модели и можно ли распространять дообученные веса. Читают её у конкретного релиза, а не у семейства; для учебного проекта — до того, как ставить локальную модель за поиск туров.

| Релиз | Лицензия | Что важно |
|---|---|---|
| Llama 3.3, Llama 4 | Llama Community License | больше 700M MAU — отдельная лицензия от Meta; «Built with Llama»; Acceptable Use Policy |
| Gemma 4 | Apache 2.0 | первый релиз Gemma под Apache 2.0 |
| Gemma 1 – Gemma 3n | Gemma Terms of Use | включают Prohibited Use Policy |
| Mistral-7B-Instruct-v0.3 | Apache 2.0 | по model card |
| Qwen3-8B | Apache 2.0 | по model card |

Деталь Llama, которую часто пересказывают неверно. Лицензия не запрещает обучать модели на выходах Llama. Она требует другого: если вы распространяете модель, созданную или дообученную на Llama или её выходах, или открываете к ней доступ, имя модели должно начинаться с «Llama».

Модели обычно берут на Hugging Face Hub. Model card показывает лицензию, размер и контекст: у Qwen3-8B это 8.2B параметров и 32 768 токенов без YaRN. Для gated-модели нужно войти в аккаунт и запросить доступ, а автор может отозвать его в любой момент, даже после одобрения.

## Quantization

Сколько видеопамяти нужно, чтобы запустить модель на 8B параметров, и почему её 4-битная версия влезает в ноутбук?

`Quantization` — хранение каждого веса в меньшем числе бит: 16 → 8 → 4. Файл и видеопамять уменьшаются, качество немного падает. Скорость зависит от runtime: если веса для вычислений распаковываются обратно, inference бывает медленнее, а со специальными kernels быстрее (авторы AWQ показывают ускорение больше чем в 3 раза относительно FP16).

Правило Hugging Face для весов: модель на X миллиардов параметров требует около 2·X ГБ в bfloat16/float16. Для 8 и 4 бит считаем так же: параметры × байты на параметр.

| Модель на 8B, только веса | Байт на параметр | Видеопамять |
|---|---|---|
| FP16 / BF16 | 2 | ≈16 ГБ |
| int8 | 1 | ≈8 ГБ |
| 4 бита | ≈0.5 | ≈4+ ГБ |

Это наша арифметика, без KV cache и накладных расходов runtime. Реальные 4-битные форматы тратят больше 4 бит на вес: GGUF `Q4_K` ≈ 4.5 бита. Замер Hugging Face на OctoCoder (~15.5B): 29 ГБ в bf16, около 15 ГБ в 8 битах и 9.5 ГБ в 4 битах.

Сверху весов идёт KV cache — память под уже обработанные токены ([[How LLMs Work]]). На входах короче 1024 токенов память почти целиком уходит на веса. На длинных входах и в многоходовом чате KV cache растёт: у той же OctoCoder на 16 000 токенов это около 15 ГБ, половина её весов в bf16.

- **GGUF** — один файл с весами и метаданными для llama.cpp и runtimes на ggml, включая Ollama. В именах файлов встречаются суффиксы вроде `Q4_K_M`; базовый тип `Q4_K` ≈ 4.5 бита на вес.
- **GPTQ** — квантование весов до 3–4 бит после обучения за один проход по модели, по приближённой информации второго порядка.
- **AWQ** — квантование только весов, удобное для железа: защищает 1% самых важных весов, отобранных по активациям.
- vLLM поддерживает AWQ, GPTQ, BitsAndBytes и другие схемы. Внутренности форматов — в [[LLM Quantization]].

Senior-деталь: квантованная модель — другая модель для eval. Ответы в 4 битах часто отличаются от 8 бит и bf16, и Hugging Face прямо говорит проверять это самому. Сменили уровень квантования — прогоните eval заново.

## Local Runtimes and .NET

Как запустить модель локально и подключить её к .NET-сервису, не меняя код поиска?

| Runtime | Для кого | Формат | Железо | API |
|---|---|---|---|---|
| Ollama | ноутбук разработчика | GGUF | CPU и GPU | native API и OpenAI-compatible `/v1`, порт 11434 |
| llama.cpp (`llama-server`) | кто хочет сам движок | GGUF, F16 | CPU и GPU | OpenAI-compatible `/v1/chat/completions` |
| vLLM | GPU-сервер в проде | AWQ, GPTQ и другие схемы | GPU | OpenAI-compatible, порт 8000 |

Ollama построен на llama.cpp: README указывает его как backend. vLLM держит KV cache через PagedAttention — алгоритм по образцу виртуальной памяти ОС. По статье это почти без потерь памяти под KV cache и в 2–4 раза больше throughput, чем у FasterTransformer и Orca. OpenAI-совместимый API значит одно: тот же клиентский код работает с облачным провайдером, шлюзом и локальным runtime, меняются endpoint и имя модели.

В .NET код сервиса зависит только от `IChatClient` ([[LLM Fundamentals]]), и реализовать его может любая библиотека. Для Ollama это `OllamaApiClient` из пакета OllamaSharp: он реализует и `IChatClient`, и `IEmbeddingGenerator`. Его же использует quickstart Microsoft Learn для локальной модели. Старый пакет `Microsoft.Extensions.AI.Ollama` deprecated: последняя версия 9.7.0-preview, NuGet рекомендует OllamaSharp.

```csharp
using Microsoft.Extensions.AI;
using OllamaSharp;
using OpenAI;
using System.ClientModel;

var builder = WebApplication.CreateBuilder(args);
var llm = builder.Configuration.GetSection("Llm");

IChatClient inner = builder.Environment.IsDevelopment()
    // Development: локальная модель в Ollama
    // (appsettings.Development.json: "Endpoint": "http://localhost:11434/", "Model": "phi3:mini")
    ? new OllamaApiClient(new Uri(llm["Endpoint"]!), llm["Model"]!)
    // остальные окружения: облачная модель через шлюз, как в LLM Fundamentals
    : new OpenAIClient(
            new ApiKeyCredential(llm["ApiKey"]!),
            new OpenAIClientOptions { Endpoint = new Uri(llm["Endpoint"]!) })
        .GetChatClient(llm["Model"]!)
        .AsIChatClient();

builder.Services.AddChatClient(inner); // код поиска получает IChatClient и не знает, кто за ним
```

К Ollama можно подключиться и OpenAI-клиентом через `/v1`: ключ клиенту нужен, но Ollama его игнорирует. `/v1` принимает tools и `response_format`, но размер контекста через него не задать. Справится ли с tools конкретная маленькая модель, показывает только eval. В учебном проекте это только сценарий: локальная LLM не запускалась, Ollama запланирована в основном для локальных embeddings.

## Self-Hosting vs API

Когда свой inference-сервер дешевле и безопаснее, чем платить провайдеру за токены?

Зачем команды поднимают модель у себя:

- данные не должны покидать периметр ([[LLM Security]]);
- нужен offline или edge;
- высокая и ровная нагрузка, при которой GPU загружен круглые сутки;
- дообученная open-weight модель, которую провайдер не хостит;
- контроль версии: модель не отключат по чужому графику, как дообученные `gpt-4.1-nano`.

Что команда берёт на себя: GPU и их простой, масштабирование, обновления, eval каждой новой модели, фильтры безопасности и дежурства. Microsoft советует бюджетировать повторные прогоны, оценку, хостинг и inference, а safety-контроли держать на уровне приложения.

Модель цены простая. API: платите за токены, постоянных расходов почти нет. Свой сервер: платите за час GPU, даже когда трафика нет. Поэтому точка безубыточности зависит от загрузки GPU. Оценка на учебном проекте: AI-поиск стоит ≈$0.001 (замер из [[LLM Fundamentals]]), 100 000 поисков в месяц — около $100. Сравните это с месячной ценой одного GPU-сервера у вашего облака, включая ночной простой. При малом трафике API почти всегда дешевле.

Средний вариант — open-weight модель, которую хостит облако. Foundry предлагает, например, gpt-oss и Llama; Bedrock — Llama, Mistral, Qwen, DeepSeek, Gemma и gpt-oss. Дообученную модель Foundry разворачивает serverless (токены плюс плата за хостинг дообученной модели) или на выделенных GPU (managed compute).

| Ситуация | Выбор |
|---|---|
| Низкий или неровный трафик, данные можно отдавать провайдеру | API |
| Нужна конкретная open-weight или дообученная модель, но без своих GPU | managed open-weight модель в облаке |
| Данные нельзя выносить, высокая ровная нагрузка, есть команда для GPU | свой inference-сервер (vLLM) |

## Pitfalls & Trade-offs

1. **Fine-tuning, чтобы научить модель фактам.** Каталог туров «вшили» в веса. Цена тура изменилась, а модель уверенно называет старую. Fine-tuning плохо усваивает новые факты и повышает галлюцинации; факты — в RAG.
2. **Fine-tuning без промпта и eval.** Команда неделями собирает датасет. Итог не с чем сравнить: лучший промпт никто не пробовал, eval set не собран.
3. **В dev и в проде разные модели.** Тесты зелёные на 4-битной локальной модели, а прод работает на облачной. Цифры eval не переносятся: 4 бита отвечают иначе, чем 8 бит и bf16. Выигрыш: бесплатная offline-разработка. Цена: вторая модель, которую тоже надо гонять через eval.
4. **«Open weights» прочитали как «можно всё».** Дообученную на Llama модель выложили под своим именем, а лицензия требует префикс «Llama». Или продукт перерос порог 700M MAU. Читайте лицензию конкретного релиза до запуска.
5. **Свой сервер ради экономии при малом трафике.** Выигрыш: контроль над данными и фиксированная цена. Цена: оплачиваемый простой GPU, дежурства и обновления. При малой нагрузке API дешевле.
6. **Дообученная модель привязана к базе.** Выигрыш: стабильный формат и короткий промпт. Цена: переобучение, когда базу отключают или выходит база лучше. LoRA-адаптер к другой базе не переносится.

## In Production

Что было бы, если: учебный проект перевёл бы чат-агента на локальную модель в Ollama для offline-разработки. В проекте этого не было, локальная модель не запускалась; ниже сценарий, а не замер.

Симптом: на длинных диалогах агент перестаёт вызывать tools, а разбор запросов возвращает не те фильтры. Ошибок нет ни в ответе, ни в логах сервиса.

Причина: system prompt, схемы tools и история не влезают в контекст Ollama по умолчанию. Сам default в документации Ollama разный: 4096 в FAQ, зависит от VRAM на странице про контекст, 2048 в справке по Modelfile. Он зависит от версии и VRAM, проверяйте.

Что Ollama делает с лишним, видно только в исходном коде: документация чата этого не описывает. По умолчанию Ollama выбрасывает самые старые сообщения, пока промпт не влезет; system message и последнее сообщение остаются. Ошибки нет, только запись в лог уровня Debug. Для MLX-моделей обрезка выключена, и поведение может меняться между версиями.

```csharp
// ❌ BAD: контекст по умолчанию — старые сообщения агента молча выпадают
// (фрагмент метода: llm, history, options, ct приходят снаружи)
IChatClient chat = new OllamaApiClient(new Uri(llm["Endpoint"]!), llm["Model"]!);
var response = await chat.GetResponseAsync(history, options, ct);
```

Исправление в два шага. Первый: задать контекст явно, например серверным default `OLLAMA_CONTEXT_LENGTH=64000 ollama serve`. Для агентов Ollama советует не меньше 64 000 токенов.

Другие способы: `/set parameter num_ctx` в `ollama run`, `num_ctx` в `options` native API или Modelfile с `PARAMETER num_ctx` и `ollama create`. Через `/v1` размер контекста запросом не задать. Цена: больший контекст — больший KV cache и больше VRAM; если модель перестала влезать в GPU, часть уйдёт на CPU и ответы замедлятся. Фактический контекст и где лежит модель показывает `ollama ps`.

Второй: следить за размером промпта. OllamaSharp кладёт в `Usage.InputTokenCount` число токенов промпта от Ollama:

```csharp
// ✅ GOOD: контекст задан явно, код замечает промпт у самого предела
// (фрагмент метода: chat, history, options, ct, logger приходят снаружи)
const int ContextLength = 64_000; // то же число, что в OLLAMA_CONTEXT_LENGTH
var response = await chat.GetResponseAsync(history, options, ct);

if (response.Usage?.InputTokenCount is long promptTokens && promptTokens >= ContextLength * 9 / 10)
{
    // Промпт у предела: Ollama могла выбросить старые сообщения без ошибки.
    logger.LogWarning("Agent prompt {PromptTokens} tokens is near context {ContextLength}", promptTokens, ContextLength);
}
```

Проверка — сигнал, а не доказательство обрезки, зато в логе сервиса появляется Warning с числами вместо «агент иногда тупит».

## Questions

> [!qard]- Prompting, RAG или fine-tuning: как выбрать и в каком порядке пробовать?
> Порядок: промпт с eval set, потом RAG, fine-tuning последним; каждый шаг оправдывают цифры eval.
> RAG добавляет знания в контекст на момент запроса. Fine-tuning меняет веса и чинит поведение: формат, тон, узкую задачу.
> Fine-tuning стоит обучения, хостинга и переобучения при смене базы. Его вариант — distillation: маленькую модель учат на ответах большой, если это разрешают условия провайдера teacher.

> [!qard]- Можно ли fine-tuning-ом «загрузить» в модель знания о каталоге? Почему нет?
> Модель плохо усваивает новые факты через fine-tuning, а выученные новые факты повышают склонность к галлюцинациям (Gekhman et al., 2024).
> Каталог меняется: веса фиксируют его на дату обучения, модель уверенно называет старую цену и не может сослаться на источник.
> Факты подают через RAG. Fine-tuning оставляют для формата, например чтобы маленькая модель, дообученная на ответах большой, стабильно выдавала JSON фильтров.

> [!qard]- Что такое LoRA и QLoRA и почему они дешевле full fine-tuning?
> LoRA замораживает веса и обучает в каждом слое две маленькие матрицы; их произведение — поправка `W + B·A`. На GPT-3 175B это в 10 000 раз меньше обучаемых параметров и в 3 раза меньше видеопамяти.
> QLoRA хранит замороженную базу в 4 битах (NF4) и обучает LoRA поверх: 65B дообучили на одной видеокарте с 48 ГБ.
> Адаптер — маленький файл, на одной базе можно держать много адаптеров. Но адаптер привязан к своей базе, а качество «на уровне full fine-tuning» показано на моделях статьи, не на любой задаче.

> [!qard]- Что такое квантование и сколько видеопамяти нужно модели на 8B параметров?
> Квантование хранит веса в меньшем числе бит. Веса 8B занимают ≈16 ГБ в FP16, ≈8 ГБ в int8 и чуть больше 4 ГБ в 4 битах.
> Сверху идёт KV cache, который растёт с длиной контекста и числом параллельных запросов, плюс накладные расходы runtime.
> Выигрыш гарантирован по памяти, а не по скорости: она зависит от runtime и kernels. Квантованная модель отвечает иначе, поэтому после смены уровня квантования eval прогоняют заново.

> [!qard]- Когда self-hosting выгоднее API, и что команда берёт на себя (включая лицензию модели)?
> Когда данные нельзя выносить из периметра, нужен offline или нагрузка высокая и ровная. API берёт плату за токены, свой сервер — за часы GPU независимо от трафика, поэтому решает загрузка; средний вариант — open-weight модель, которую хостит облако.
> Команда берёт на себя GPU и простой, масштабирование, обновления, eval каждой модели, safety и дежурства. И лицензию релиза: у Llama это порог 700M MAU, Acceptable Use Policy и префикс «Llama» в имени производной модели, которую распространяют или к которой открывают доступ.

> [!qard]- Как подключить локальную модель к .NET-сервису и что сломается при переходе с облачной модели?
> Через `IChatClient`: для Ollama это `OllamaApiClient` из OllamaSharp, старый `Microsoft.Extensions.AI.Ollama` deprecated. Конфиг выбирает клиента, код поиска не меняется.
> Ломается поведение, а не API. Маленькая модель хуже держит tools и JSON, а контекст Ollama по умолчанию зависит от версии и VRAM и может оказаться мал, и старые сообщения выпадают без ошибки; через `/v1` размер контекста не задать.
> Контекст задают явно (`OLLAMA_CONTEXT_LENGTH`, Modelfile), следят за `InputTokenCount` и гоняют eval на той модели, которая реально работает.

## Related

- [[LLM Fundamentals]] — токены, стоимость, `IChatClient` и gateway.
- [[How LLMs Work]] — веса, KV cache, prefill и decode.
- [[Fine-Tuning]] — датасет, гиперпараметры, DPO и RFT, оценка дообученной модели.
- [[LLM Quantization]] — GPTQ, AWQ, GGUF k-quants и потеря качества.
- [[LLM Serving]] — vLLM в проде: batching, multi-LoRA, GPU.
- [[RAG and Grounding]] — как подавать факты в контекст.
- [[Prompt Engineering and Structured Output]] — few-shot и JSON schema.
- [[LLM Evaluation]] — eval, который решает каждый шаг.
- [[LLM in Production]] — стоимость и деградация.
- [[LLM Security]] — данные за пределами периметра.
- [[Embeddings and Vector Search]] — локальные embedding-модели.

## References

- OpenAI — Optimizing LLM accuracy: https://developers.openai.com/api/docs/guides/optimizing-llm-accuracy
- OpenAI — Model optimization: https://developers.openai.com/api/docs/guides/model-optimization
- OpenAI — Supervised fine-tuning: https://developers.openai.com/api/docs/guides/supervised-fine-tuning
- OpenAI — Distillation: https://developers.openai.com/api/docs/guides/distillation
- OpenAI — Terms of Use: https://openai.com/policies/row-terms-of-use/
- Anthropic — Prompt engineering overview: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/overview
- Anthropic — Commercial Terms: https://www.anthropic.com/legal/commercial-terms
- Microsoft Learn — Foundry fine-tuning overview: https://learn.microsoft.com/en-us/azure/foundry/fine-tuning/overview
- Microsoft Learn — Foundry models sold directly by Azure: https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-sold-directly-by-azure
- Microsoft Learn — Chat with a local model: https://learn.microsoft.com/en-us/dotnet/ai/quickstarts/chat-local-model
- Microsoft Learn — Microsoft.Extensions.AI: https://learn.microsoft.com/en-us/dotnet/ai/microsoft-extensions-ai
- NuGet — Microsoft.Extensions.AI.Ollama: https://www.nuget.org/packages/Microsoft.Extensions.AI.Ollama
- OllamaSharp: https://github.com/awaescher/OllamaSharp
- Amazon Bedrock — Fine-tuning: https://docs.aws.amazon.com/bedrock/latest/userguide/custom-model-fine-tuning.html
- Amazon Bedrock — Models at a glance: https://docs.aws.amazon.com/bedrock/latest/userguide/model-cards.html
- Gekhman et al., 2024 — Does Fine-Tuning LLMs on New Knowledge Encourage Hallucinations?: https://arxiv.org/abs/2405.05904
- Hinton, Vinyals, Dean, 2015 — Distilling the Knowledge in a Neural Network: https://arxiv.org/abs/1503.02531
- Hu et al., 2021 — LoRA: https://arxiv.org/abs/2106.09685
- Dettmers et al., 2023 — QLoRA: https://arxiv.org/abs/2305.14314
- Hugging Face — PEFT: https://huggingface.co/docs/peft/index
- Meta — Llama 3.3 Community License: https://dev.meta.ai/llama/llama3\_3/license
- Meta — Llama 4 License: https://raw.githubusercontent.com/meta-llama/llama-models/main/models/llama4/LICENSE
- Google — Gemma 4 under Apache 2.0: https://opensource.googleblog.com/2026/03/gemma-4-expanding-the-gemmaverse-with-apache-20.html
- Google — Gemma Terms of Use: https://ai.google.dev/gemma/terms
- Hugging Face — Mistral-7B-Instruct-v0.3: https://huggingface.co/mistralai/Mistral-7B-Instruct-v0.3
- Hugging Face — Qwen3-8B: https://huggingface.co/Qwen/Qwen3-8B
- OSI — Open Source AI Definition 1.0: https://opensource.org/ai/open-source-ai-definition
- OSI — Meta's Llama license is still not Open Source: https://opensource.org/blog/metas-llama-license-is-still-not-open-source
- Hugging Face — Gated models: https://huggingface.co/docs/hub/models-gated
- Hugging Face — Optimizing LLMs for speed and memory: https://huggingface.co/docs/transformers/llm\_tutorial\_optimization
- ggml — GGUF specification: https://github.com/ggml-org/ggml/blob/master/docs/gguf.md
- Hugging Face — GGUF: https://huggingface.co/docs/hub/gguf
- Frantar et al., 2022 — GPTQ: https://arxiv.org/abs/2210.17323
- Lin et al., 2023 — AWQ: https://arxiv.org/abs/2306.00978
- vLLM — Quantization: https://docs.vllm.ai/en/latest/features/quantization/
- vLLM — LoRA adapters: https://docs.vllm.ai/en/latest/features/lora.html
- vLLM — Quickstart: https://docs.vllm.ai/en/latest/getting\_started/quickstart/
- Kwon et al., 2023 — PagedAttention: https://arxiv.org/abs/2309.06180
- Ollama — FAQ: https://github.com/ollama/ollama/blob/main/docs/faq.md
- Ollama — Context length: https://docs.ollama.com/context-length
- Ollama — OpenAI compatibility: https://docs.ollama.com/api/openai-compatibility
- Ollama — Modelfile reference: https://raw.githubusercontent.com/ollama/ollama/main/docs/modelfile.mdx
- Ollama — server/prompt.go: https://github.com/ollama/ollama/blob/main/server/prompt.go
- llama.cpp — llama-server README: https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md
