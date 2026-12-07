---
publish: true
title: LLM Fundamentals
created: 2026-12-02
modified: 2026-12-07T16:16:14.800Z
published: 2026-12-07T16:16:14.800Z
tags:
  - llm
  - ai-engineering
  - llm-cost
summary: "Токены, context window, temperature, лимит вывода, стоимость, reasoning и выбор модели: базовые параметры LLM API, которые нужно понимать до первой фичи в проде."
status: done
order: 1
---

> [!summary]
> LLM генерирует ответ по одному токену, и всё вокруг неё считается в токенах: лимиты, цена, время ответа.
> Несколько параметров запроса (context window, temperature, max output tokens, reasoning, модель) решают, сколько фича стоит, как быстро отвечает и ломается ли она на длинных входах.
> После этой заметки вы посчитаете стоимость фичи до запуска и объясните, почему JSON от модели пришёл обрезанным.

## Tokens

Почему лимиты и счёт за LLM считаются в токенах, а не в символах?

LLM предсказывает следующий токен по всем токенам перед ним. Ответ строится циклом: предсказать токен, дописать его к тексту, повторить.

`Token` — слово, часть слова или знак из фиксированного словаря модели. Текст режет на токены tokenizer, например по алгоритму BPE: частые сочетания символов склеиваются в один токен. Подробно — в [[Tokenization]].

- Для английского текста OpenAI даёт правило: 1 токен ≈ 4 символа. Для других языков соотношение другое.
- Число токенов зависит от tokenizer модели, языка и типа контента.
- Tokenizer меняется между поколениями. У Claude 4.7 и новее тот же текст даёт примерно на 30% больше токенов.

В токенах считается всё: context window, лимит вывода и счёт. Сменили модель, и тот же промпт может стать дороже.

Не оценивайте токены через `string.Length`. Реальный расход приходит в ответе, в поле usage (`UsageDetails` в Microsoft.Extensions.AI). Для оценки до отправки у Anthropic есть token counting API.

## Context Window

Что происходит, когда история чата перестаёт влезать в context window?

`Context window` — максимум токенов, которые модель видит за один вызов. В него входит всё: system prompt, сообщения, результаты tools, определения tools и сам ответ, включая reasoning.

Chat API не помнит прошлые вызовы. Клиент каждый раз заново отправляет всю историю. В Microsoft.Extensions.AI список сообщений для `GetResponseAsync` и есть история: ваш код хранит его и дописывает ответы. Поэтому каждый ход чата дороже предыдущего.

Переполнение у провайдеров ведёт себя по-разному:

- Anthropic: если input больше окна, приходит 400 «prompt is too long». На Claude 4.5+ input плюс `max_tokens` может превышать окно: генерация просто остановится на границе.
- OpenRouter: на endpoints с окном до 8k плагин context compression молча вырезает сообщения из середины промпта. Без него длинный промпт падает с ошибкой.

Вы не выбираете, что вырежет шлюз. Поэтому что отправить в окно, решает ваш код.

Длинный контекст ещё и ухудшает ответы. С ростом числа токенов точность падает (Anthropic называет это context rot). Факт из середины длинного контекста модель находит хуже, чем из начала или конца («lost in the middle»).

Стратегии: system prompt плюс последние N сообщений, summary старых ходов или подтягивание только нужных фактов ([[RAG]]). В учебном проекте каталог — 67 туров, но rerank получает только 10 кандидатов после поиска.

```csharp
// ❌ BAD: история растёт без предела — каждый ход платим за всё, что отправили
history.Add(new ChatMessage(ChatRole.User, userText));
var response = await chat.GetResponseAsync(history, options, ct);
history.AddMessages(response);

// ✅ GOOD: system prompt + только последние сообщения
const int MaxMessages = 20; // ≈ 10 ходов «вопрос — ответ»
var window = new List<ChatMessage> { systemPrompt };
window.AddRange(history.TakeLast(MaxMessages));
var response = await chat.GetResponseAsync(window, options, ct);
```

## Temperature and top\_p

Даёт ли `temperature = 0` одинаковый ответ на одинаковый запрос?

На каждом шаге модель выдаёт вероятность для каждого токена словаря. Sampling выбирает один из них.

- `Temperature` меняет форму вероятностей. Низкая — почти всегда выигрывает самый вероятный токен. Высокая — ответ случайнее.
- `top_p` оставляет только токены, которые вместе дают верхние p вероятности: 0.1 — верхние 10%.

OpenAI советует менять один из двух параметров, а не оба.

`Temperature = 0` не гарантирует одинаковый ответ. Даже с `seed` OpenAI обещает только best effort. Подробнее — в [[Sampling]].

В учебном проекте разборщики запросов и агент работают с `Temperature = 0`. Так версии промпта сравнивают по цифрам eval, а не по удаче сэмплинга. Креативному тексту можно дать значение выше.

На reasoning-моделях эти параметры могут быть запрещены. OpenAI советует убирать `temperature` и `top_p`, когда reasoning включён. Anthropic на Claude 4.7 и новее отвечает 400 на `temperature`, `top_p` и `top_k`. Перед сменой модели проверьте, что она принимает.

> [!warning] Unverified
> Модель проекта, Claude Haiku 5.5, относится к Claude 4.7+. Проект ходит через OpenRouter, и что тот делает с `temperature` (пропускает, молча отбрасывает или возвращает ошибку), не проверено. Если отбрасывает, `Temperature = 0` в проекте ничего не меняет.

## Max Output Tokens

Почему JSON от модели иногда приходит обрезанным посередине?

`Max output tokens` — жёсткий потолок на сгенерированные токены. Если он достигнут, ответ обрывается на полуслове, а HTTP-ответ при этом успешный.

Обрезку видно только по finish reason:

| API | Закончила сама | Упёрлась в лимит |
|---|---|---|
| OpenAI Chat Completions | `stop` | `length` |
| Anthropic Messages | `end_turn` | `max_tokens`, `model_context_window_exceeded` |
| Microsoft.Extensions.AI | `ChatFinishReason.Stop` | `ChatFinishReason.Length` |

Проверяйте finish reason до парсинга.

Лимит защищает от ответа, который пошёл вразнос. Слишком низкий лимит режет нормальные ответы, поэтому его подбирают по замерам с запасом.

Reasoning-токены входят в тот же лимит: у OpenAI, у Anthropic и у большинства провайдеров за OpenRouter. Лимит может кончиться ещё до видимого текста, а input и reasoning всё равно оплачены.

В учебном проекте rerank при лимите 1000 обрывался в 13% запросов из-за скрытого reasoning, при 3000 сбоев не стало.

## Cost and Latency

Как оценить, сколько будет стоить AI-поиск в месяц, ещё до запуска?

Цена указывается за миллион токенов (MTok), отдельно за input и за output. У Anthropic output дороже input.

Стоимость вызова = input-токены × цена input + output-токены × цена output. Дальше умножаем на число вызовов за одно использование фичи и на трафик.

```csharp
// Цены из конфига: они меняются чаще, чем код
public sealed record ModelPrices(decimal InputPerMillion, decimal OutputPerMillion);

static decimal CostUsd(UsageDetails usage, ModelPrices prices) =>
    (usage.InputTokenCount ?? 0) * prices.InputPerMillion / 1_000_000m
    + (usage.OutputTokenCount ?? 0) * prices.OutputPerMillion / 1_000_000m;

var response = await chat.GetResponseAsync(messages, options, ct);
if (response.Usage is { } usage)
    logger.LogInformation("Search LLM cost {CostUsd}", CostUsd(usage, prices));
```

В учебном проекте один AI-поиск стоит ≈ \$0.001. Прикидка на прод (допущение, не замер): ≈ \$250 в месяц. Стоимость растёт линейно с трафиком.

Время ответа складывается из двух частей. Длинный промпт задерживает первый токен. Дальше ответ генерируется по одному токену, так что длинный ответ ещё и медленнее. Механика — в [[LLM Internals]].

Рычаги: кэш, router, который отвечает кодом без LLM (в проекте −27%), более дешёвая модель, лимит токенов, дневной бюджет. У Anthropic есть ещё prompt caching и Batch API для задач, которые не ждут ответа сразу. Подробно — в [[LLM Operations]].

## Reasoning Mode

Если reasoning делает ответы умнее, почему не включить его везде?

В reasoning mode модель перед ответом генерирует «размышления». Они оплачиваются как output-токены, занимают окно, съедают лимит вывода и добавляют секунды.

Глубину задаёт effort: от `none` до `high` и выше, набор зависит от модели. В Microsoft.Extensions.AI это `ChatOptions.Reasoning`. Провайдер переводит эту опцию best effort и может её проигнорировать.

Замер учебного проекта на rerank (nDCG@10 — качество порядка первых 10 результатов, 1.0 — идеал):

| Rerank | nDCG@10 test | Время | Решение |
|---|---|---|---|
| Базовая линия | 0.785 | 3.8 s | — |
| Reasoning Low | 0.780 | 2.9 s | принято: качество в пределах шума, быстрее и дешевле |
| Reasoning None | 0.768 | 1.6 s | отклонено: слишком близко к порогу качества |

Включать reasoning или нет, решает eval на конкретной задаче:

- многошаговая логика и планирование — включать;
- rerank — низкий effort;
- извлечение полей, классификация — выключать.

## Model Choice and LLM Gateway

Как сменить модель или провайдера, не переписывая код сервиса?

Модель выбирают по своему eval. Начните с самой маленькой, которая проходит eval. В учебном проекте Sonnet набрал на сценариях агента те же 29/30, что и Haiku, но стоил в 14 раз дороже. Свои модели и fine-tuning — в [[Model Adaptation]].

`IChatClient` из Microsoft.Extensions.AI — один интерфейс для чата с любым провайдером. Сервис зависит только от него: провайдера можно сменить, в тестах подменить клиента. Клиенты складываются в pipeline middleware: кэш, вызов функций, OpenTelemetry.

`LLM gateway` — прокси с одним ключом и одним API для многих моделей. OpenRouter работает с OpenAI SDK через base URL, и модель меняется правкой конфига.

```csharp
var llm = builder.Configuration.GetSection("Llm");

var openRouter = new OpenAIClient(
    new ApiKeyCredential(llm["ApiKey"]!),
    new OpenAIClientOptions
    {
        // единственная строка, которая знает о шлюзе
        Endpoint = new Uri("https://openrouter.ai/api/v1"),
    });

IChatClient inner = openRouter.GetChatClient(llm["Model"]!).AsIChatClient();

builder.Services.AddChatClient(inner) // возвращает ChatClientBuilder для middleware
    .UseOpenTelemetry();
```

Шлюз даёт fallback (OpenRouter: массив `models` по приоритету) и централизованные лимиты токенов (Azure API Management). Цена: лишний сетевой hop, ещё один вендор видит промпты, падение шлюза отключает все модели.

Шлюз прячет разницу в API, но не в поведении. Reasoning-опции могут молча игнорироваться, а sampling-параметры новые Claude отвергают.

## Pitfalls & Trade-offs

1. **`Temperature = 0` как гарантия детерминизма.** Eval даёт разные цифры в двух прогонах, и команда «чинит» промпт, который не был сломан. Сравнивайте по нескольким прогонам.
2. **История чата без предела.** На 20-м ходу клиент шлёт 19 предыдущих. Цена хода растёт, пока Anthropic не вернёт 400. На маленьком окне OpenRouter вместо ошибки молча вырежет середину.
3. **Оценка токенов через `string.Length`.** Budget guard настроили на одной модели, перешли на Claude 4.7+, и тот же текст стал на ~30% длиннее в токенах. Берите число из usage.
4. **Reasoning без замера.** Выигрыш: качество на многошаговых задачах. Цена: секунды и output-токены там, где они не нужны, и обрезанные ответы, если лимит не подняли.
5. **Самая большая модель по умолчанию.** Выигрыш: запас качества, который может не понадобиться. Цена: в 14 раз дороже за тот же результат.
6. **Шлюз посередине.** Выигрыш: один API и быстрая смена моделей. Цена: лишний hop, третья сторона видит данные, single point of failure. Fallback OpenRouter срабатывает на любую ошибку, и баг в промпте превращается в тихий переход на другую модель.

## In Production

Учебный проект, разбор «мечт» (bucket list): пользователь пишет свободным текстом, куда хочет поехать, модель возвращает JSON. На длинных списках разбор иногда падал на невалидном JSON.

Причина: при `MaxOutputTokens = 400` ответ обрывался, потому что лимит включает скрытый reasoning. Лимит подняли до 1000, после чего сбоев не было ни на списке из 40 мечт, ни на списке из 426.

```csharp
// ❌ BAD: 400 токенов делят reasoning и JSON — длинный список обрывается посреди объекта
var options = new ChatOptions { MaxOutputTokens = 400 };
var response = await chat.GetResponseAsync(messages, options, ct);
return JsonSerializer.Deserialize<DreamList>(response.Text)!; // JsonException на обрывке

// ✅ GOOD: лимит по замерам с запасом + проверка finish reason до парсинга
var options = new ChatOptions { MaxOutputTokens = 1000 };
var response = await chat.GetResponseAsync(messages, options, ct);

if (response.FinishReason == ChatFinishReason.Length)
{
    // Ответ обрезан лимитом: это не JSON, а его начало. Падаем с понятной ошибкой.
    logger.LogWarning("Dream parsing hit MaxOutputTokens={Limit}", options.MaxOutputTokens);
    throw new InvalidOperationException("Dream parsing output was truncated by MaxOutputTokens.");
}

return JsonSerializer.Deserialize<DreamList>(response.Text)!;
```

Проект исправил баг только подъёмом лимита. Проверка `ChatFinishReason.Length` — защита сверху: следующий слишком длинный ввод даст понятную ошибку в логе, а не загадочный `JsonException`.

> [!warning] Unverified
> В проекте вызов идёт через OpenRouter и OpenAI-адаптер. `ChatFinishReason.Length` появится, только если OpenRouter вернёт `finish_reason: "length"` для моделей Claude. Это не проверено.

## Questions

> [!qard]- Что такое токен и почему стоимость и лимиты LLM считаются в токенах?
> Токен — слово, часть слова или знак из словаря модели; модель генерирует ответ по одному токену, поэтому окно, лимит вывода и цена считаются в них.
> Число токенов зависит от tokenizer, языка и типа контента; для английского — около 4 символов на токен.
> Поэтому расход берут из usage, а не из длины строки. При смене модели число токенов может вырасти (у Claude 4.7+ примерно на 30%).

> [!qard]- Чем temperature отличается от top\_p, и даёт ли temperature = 0 детерминированный ответ?
> Temperature меняет форму распределения: низкая почти всегда выбирает самый вероятный токен. `top_p` отрезает хвост: выбор только из токенов, дающих верхние p вероятности. Крутят один из двух.
> Детерминизм не гарантирован даже с `seed`, поэтому eval сравнивают по нескольким прогонам.
> На reasoning-моделях и Claude 4.7+ эти параметры надо убрать, иначе запрос может получить 400.

> [!qard]- Что делать, когда диалог не влезает в context window?
> API stateless: клиент каждый раз шлёт всю историю, и она вместе с ответом должна влезть в окно. При переполнении обычно приходит ошибка; OpenRouter на маленьких окнах может молча вырезать середину.
> Окном управляет свой код: system prompt + последние N сообщений, summary старых ходов или RAG.
> Компромисс: обрезка теряет ранние факты, summary стоит отдельного вызова, RAG требует поиска. И длинный контекст сам снижает точность.

> [!qard]- Как оценить стоимость LLM-фичи до запуска и какие рычаги её снижают?
> Цена вызова = input-токены × цена input + output-токены × цена output (за миллион). Умножаем на вызовы за одно использование и на трафик; токены берём из usage на тестовом прогоне.
> Рычаги: модель меньше, короче промпт, лимит вывода, кэш, router без LLM, дневной бюджет.
> Каждый рычаг проверяют eval, иначе экономия оплачивается качеством.

> [!qard]- Когда включать reasoning mode, а когда это пустая трата?
> Reasoning полезен на многошаговой логике и планировании и не нужен на извлечении полей и классификации.
> Скрытые токены оплачиваются как output, занимают окно и входят в лимит вывода: они добавляют секунды и могут обрезать ответ.
> Решают по eval: в учебном проекте Low на rerank дал то же качество за 2.9 s вместо 3.8 s, а None опустил качество к порогу.

> [!qard]- Зачем `IChatClient` и LLM gateway, и чем вы платите за эту абстракцию?
> `IChatClient` отвязывает код от провайдера и даёт pipeline middleware. Gateway даёт один ключ и один API для многих моделей, fallback и смену модели через конфиг.
> Цена: лишний hop, ещё одна компания видит промпты, падение шлюза отключает все модели.
> Привязка к провайдеру остаётся в поведении: reasoning маппится best effort, sampling-параметры новые модели отвергают, части API у шлюза может не быть.

## Related

- [[Tokenization]] — как BPE строит словарь и как считать токены в .NET.
- [[Sampling]] — top\_k, penalties, `seed`, logprobs.
- [[RAG]] — как не отправлять весь каталог в промпт.
- [[Prompt Engineering]] — JSON schema, валидация и retry.
- [[AI Agents]] — agent loop, лимиты шагов, router без LLM.
- [[LLM Operations]] — кэши, observability, бюджеты, деградация.
- [[LLM Security]] — PII и prompt injection.
- [[LLM Evaluation]] — golden sets и как мерили «то же качество».
- [[Vector Search]] — embeddings: другой тип модели.
- [[Model Adaptation]] — свои модели и fine-tuning.
- [[LLM Internals]] — что внутри transformer.

## References

- OpenAI — What are tokens and how to count them: https://help.openai.com/en/articles/4936856-what-are-tokens-and-how-to-count-them
- OpenAI — Chat Completions API reference: https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
- OpenAI — Conversation state: https://developers.openai.com/api/docs/guides/conversation-state
- OpenAI — Reasoning models: https://developers.openai.com/api/docs/guides/reasoning
- OpenAI — Latency optimization: https://developers.openai.com/api/docs/guides/latency-optimization
- OpenAI — Deployment checklist: https://developers.openai.com/api/docs/guides/deployment-checklist
- Anthropic — Pricing: https://platform.claude.com/docs/en/about-claude/pricing
- Anthropic — Context windows: https://platform.claude.com/docs/en/build-with-claude/context-windows
- Anthropic — Working with messages: https://platform.claude.com/docs/en/build-with-claude/working-with-messages
- Anthropic — Extended thinking: https://platform.claude.com/docs/en/build-with-claude/extended-thinking
- OpenRouter — Quickstart: https://openrouter.ai/docs/quickstart
- OpenRouter — Message transforms: https://openrouter.ai/docs/guides/features/message-transforms
- OpenRouter — Reasoning tokens: https://openrouter.ai/docs/guides/best-practices/reasoning-tokens
- OpenRouter — Model fallbacks: https://openrouter.ai/docs/guides/routing/model-fallbacks
- Microsoft Learn — IChatClient: https://learn.microsoft.com/en-us/dotnet/ai/ichatclient
- Microsoft Learn — ChatOptions: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatoptions
- Microsoft Learn — ChatFinishReason: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatfinishreason
- Microsoft Learn — UsageDetails: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.usagedetails
- Microsoft Learn — Azure API Management AI gateway: https://learn.microsoft.com/en-us/azure/api-management/genai-gateway-capabilities
- openai-dotnet README: https://github.com/openai/openai-dotnet/blob/main/README.md
- Liu et al., 2023 — Lost in the Middle: https://arxiv.org/abs/2307.03172
- Holtzman et al., 2019 — The Curious Case of Neural Text Degeneration: https://arxiv.org/abs/1904.09751
