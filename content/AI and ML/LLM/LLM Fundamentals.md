---
publish: true
title: LLM Fundamentals
created: 2026-12-02
modified: 2026-12-07T14:44:30.768Z
published: 2026-12-07T14:44:30.768Z
tags:
  - llm
  - ai-engineering
  - llm-cost
summary: "Токены, context window, temperature, лимит вывода, стоимость, reasoning и выбор модели: базовые параметры LLM API, которые нужно понимать до первой фичи в проде."
status: done
---

> [!summary]
> LLM генерирует ответ по одному токену, и всё вокруг неё считается в токенах: лимиты, цена, время ответа.
> Несколько параметров запроса (context window, temperature, max output tokens, reasoning, модель) решают, сколько фича стоит, как быстро отвечает и ломается ли она на длинных входах.
> Senior должен уметь посчитать стоимость фичи до запуска и объяснить, почему JSON от модели пришёл обрезанным.

## Tokens

Почему лимиты и счёт за LLM считаются в токенах, а не в символах, и почему один и тот же текст у разных моделей стоит по-разному?

LLM предсказывает следующий токен по всем токенам перед ним. Ответ строится циклом: предсказать токен, дописать его к тексту, повторить.

`Token` — слово, часть слова или знак из фиксированного словаря модели. Текст режет на токены tokenizer, например по алгоритму BPE (byte-pair encoding: частые сочетания символов склеиваются в один токен). Как строится словарь, разобрано в [[Tokenization]].

- Для английского текста OpenAI даёт правило: 1 токен ≈ 4 символа.
- Для других языков соотношение символов, слов и токенов другое, и цифр OpenAI не даёт.
- Anthropic: число токенов для одного текста зависит от tokenizer модели, языка и типа контента.
- Tokenizer меняется между поколениями моделей. У Claude 4.7 и новее (и Claude Mythos Preview) новый tokenizer даёт примерно на 30% больше токенов для того же текста.

В токенах считается всё: размер context window, лимит вывода и счёт за запрос. Сменили модель или tokenizer, и тот же промпт может обойтись дороже.

Senior-деталь: не оценивайте токены через `string.Length`. Реальный расход приходит в ответе, в поле usage (`UsageDetails` в Microsoft.Extensions.AI). Для оценки до отправки у Anthropic есть token counting API.

## Context Window

Что происходит, когда история чата перестаёт влезать в context window?

`Context window` — максимум токенов, которые модель видит за один вызов. В него входит всё: system prompt, все сообщения (включая результаты tools и документы), определения tools и сам ответ, включая reasoning.

Chat API не помнит прошлые вызовы. Каждый запрос независим, поэтому клиент заново отправляет всю историю. В Microsoft.Extensions.AI список сообщений для `GetResponseAsync` и есть история: вызывающий код хранит его и дописывает туда каждый ответ. Значит, каждый следующий ход чата дороже предыдущего.

Переполнение у провайдеров ведёт себя по-разному:

- Anthropic: если сам input больше окна, любая модель возвращает 400 `invalid_request_error` («prompt is too long»).
- Anthropic, Claude 4.5 и новее: если input плюс `max_tokens` больше окна, запрос принимается. Генерация останавливается на границе окна со `stop_reason: "model_context_window_exceeded"`.
- OpenRouter: плагин context compression вырезает сообщения из середины промпта, пока тот не влезет. По умолчанию он включён только у endpoints с окном 8k (8 192 токена) и меньше. Без него неподходящий промпт падает с ошибкой.

Обрезка OpenRouter вырезает середину диалога, и вы не выбираете, что пропадёт. Поэтому что отправить в окно, решает ваш код.

Длинный контекст ещё и ухудшает ответы. С ростом числа токенов точность и recall падают, Anthropic называет это context rot. Модели хуже находят факт в середине длинного контекста, чем в начале или в конце («lost in the middle»).

Стратегии: оставить system prompt и последние N сообщений, сжать старые ходы в summary или подтягивать только нужные факты (RAG, см. [[RAG and Grounding]]). В учебном проекте каталог — 67 туров, но rerank (модель переставляет найденных кандидатов по релевантности) получает только 10 кандидатов после поиска.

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

На каждом шаге модель выдаёт вероятность для каждого токена словаря. Sampling выбирает из них один токен.

`Temperature` меняет форму этих вероятностей. У OpenAI диапазон от 0 до 2: высокие значения делают ответ случайнее, низкие делают его сфокусированнее и детерминированнее. При значении около 0 почти всегда выигрывает самый вероятный токен.

`top_p` (nucleus sampling) оставляет только токены, которые вместе дают верхние `top_p` вероятностной массы: 0.1 значит верхние 10%. Метод описан в статье Holtzman et al., 2019. OpenAI советует менять temperature или `top_p`, но не оба сразу.

`Temperature = 0` не гарантирует одинаковый ответ. Даже с `seed` OpenAI делает только best effort и прямо пишет «Determinism is not guaranteed»; смену бэкенда показывает `system_fingerprint`. Про `seed` и другие ручки подробнее в [[Sampling Parameters]].

В учебном проекте агент и разборщики запросов работают с `Temperature = 0`, чтобы сравнивать версии промпта по цифрам eval (прогона фиксированного набора примеров с оценкой). Креативному тексту, например дайджесту, можно дать значение выше.

```csharp
var parserOptions = new ChatOptions
{
    // eval сравнивает версии промпта, а не удачу сэмплинга
    Temperature = 0,
};
```

> [!warning] Unverified
> Модель проекта, Claude Haiku 5.5, относится к Claude 4.7+, где Anthropic отвечает 400 на `temperature` (см. ниже). Проект ходит через OpenRouter, и что тот делает с параметром (пропускает, молча отбрасывает или возвращает ошибку), не проверено. Если отбрасывает, `Temperature = 0` в проекте ничего не меняет: это и есть тихая зависимость от провайдера из раздела про gateway.

Senior-деталь: на reasoning-моделях эти параметры могут быть запрещены. OpenAI советует убирать `temperature` и `top_p`, когда reasoning effort не `none`. Anthropic не поддерживает `temperature`, `top_p` и `top_k` на Claude 4.7 и новее, Claude Mythos Preview и любых моделях начиная с API version `2026-10-21`; там такой запрос получает 400. Перед сменой модели проверьте, принимает ли она `Temperature`.

## Max Output Tokens

Почему JSON от модели иногда приходит обрезанным посередине?

`Max output tokens` — жёсткий потолок на сгенерированные токены. Модель может закончить раньше, но не позже. Если потолок достигнут, ответ обрывается на полуслове, а HTTP-ответ при этом успешный.

Обрезку видно только по finish reason:

| Провайдер / API | Модель закончила сама | Упёрлась в лимит |
|---|---|---|
| OpenAI Chat Completions | `stop` | `length` |
| Anthropic Messages | `stop_reason` не `max_tokens` | `max_tokens` |
| Microsoft.Extensions.AI | `ChatFinishReason.Stop` | `ChatFinishReason.Length` |

OpenAI-адаптер Microsoft.Extensions.AI переводит OpenAI `Length` в `ChatFinishReason.Length`. У Anthropic при `max_tokens` в ответе может вообще не быть text-блока. Проверяйте finish reason до парсинга.

Лимит нужен, чтобы ответ, который пошёл вразнос, не съел деньги и время. Слишком низкий лимит режет нормальные ответы, поэтому его подбирают по замерам реальных ответов с запасом.

Senior-деталь: reasoning-токены входят в тот же лимит. Так у OpenAI (`max_completion_tokens`, `max_output_tokens`), у Anthropic (thinking входит в `max_tokens`) и у большинства провайдеров за OpenRouter. Лимит может кончиться ещё до видимого текста: OpenAI Responses API тогда вернёт `status: incomplete` (в Chat Completions это `finish_reason: length`), а input и reasoning всё равно оплачены.

В учебном проекте разбору «мечт» дали 1000 токенов (при 400 ответ иногда обрывался), агенту 2000. Rerank при лимите 1000 обрывался в 13% запросов из-за скрытого reasoning, при 3000 сбоев не стало.

## Cost and Latency

Как оценить, сколько будет стоить AI-поиск в месяц, ещё до запуска?

Цена указывается за миллион токенов (MTok), отдельно за input и за output. У Anthropic output дороже input.

Формула для одного вызова: input-токены × цена input / 1 000 000 + output-токены × цена output / 1 000 000. Дальше умножаем на число вызовов за одно использование фичи и на трафик.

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

Замеры учебного проекта:

- AI-поиск ≈ $0.001: разбор запроса ≈ $0.0003 + rerank ≈ \$0.0006.
- Ход чата ≈ $0.001–0.002, сессия из 5 ходов ≈ $0.005–0.01.

Прикидка на прод в проекте помечена как допущение, а не замер: 500 000 визитов в месяц и 10% пользователей AI дают ≈ \$250 в месяц на LLM. Стоимость растёт линейно с трафиком.

Время ответа складывается из двух частей. Длинный промпт задерживает первый токен, особенно если большая часть input новая. Дальше ответ генерируется циклом по одному токену, так что длинный ответ ещё и медленнее.

Рычаги проекта: точный кэш, router, который отвечает кодом без LLM (−27%), более дешёвая модель, лимит токенов и дневной бюджет. Anthropic добавляет prompt caching и Batch API для задач, которые не ждут ответа сразу. Подробно о них в [[LLM in Production]].

## Reasoning Mode

Если reasoning делает ответы умнее, почему не включить его везде?

В reasoning mode модель перед ответом генерирует «размышления». У OpenAI reasoning-токены через API не видны; Anthropic возвращает сокращённые (summarized) thinking-блоки. В обоих случаях они занимают место в context window и оплачиваются как output-токены. Они же съедают лимит вывода и добавляют секунды к ответу.

Глубину задаёт effort. У OpenAI значения зависят от модели: от `none` и `minimal` до `high`, `xhigh` и `max`. OpenRouter принимает те же имена в `reasoning.effort`. У новых моделей Anthropic это adaptive thinking плюс `effort`; на Claude Haiku 5.5 по умолчанию `"medium"`.

В Microsoft.Extensions.AI это `ChatOptions.Reasoning` (тип `ReasoningOptions`, свойство `Effort`). Провайдер переводит эти опции best effort и может их проигнорировать.

Замер учебного проекта на rerank. nDCG@10 меряет качество порядка первых 10 результатов, 1.0 означает идеальный порядок.

| Rerank | nDCG@10 dev / test | Время rerank | Решение |
|---|---|---|---|
| Было (базовая линия) | 0.823 / 0.785 | 3.8 s | базовая линия |
| Reasoning Low | 0.817 / 0.780 | 2.9 s | принято: качество в пределах шума, на 25% быстрее и на 30% дешевле |
| Reasoning None | 0.804 / 0.768 | 1.6 s | отклонено: слишком близко к порогу качества |

У OpenRouter нет rerank API, поэтому «быстрый reranker» в проекте — та же модель с меньшим effort.

Включать reasoning или нет, решает eval на конкретной задаче. Обычно картина такая:

| Задача | Reasoning | Почему |
|---|---|---|
| Многошаговая логика, планирование, математика | включать | здесь «размышления» окупаются качеством |
| Rerank кандидатов | низкий effort | по замеру выше качество то же, ответ быстрее |
| Извлечение полей, классификация, форматирование | выключать | платим секундами и токенами за простую задачу |

## Model Choice and LLM Gateway

Как сменить модель или провайдера LLM, не переписывая код сервиса?

Модель выбирают по своему eval. Начните с самой маленькой модели, которая проходит eval, и поднимайтесь только там, где цифры падают. В учебном проекте Sonnet набрал на сценариях агента те же 29/30, что и Haiku, но стоил в 14 раз дороже. Свои модели и fine-tuning — отдельная тема: [[Model Adaptation and Self-Hosting]].

`IChatClient` из Microsoft.Extensions.AI — один интерфейс для чата с любым провайдером. Код сервиса зависит только от него, поэтому провайдера можно сменить, тесты подменяют клиента, а middleware переиспользуется. Клиенты складываются в pipeline: кэш, вызов функций, OpenTelemetry.

`LLM gateway` — прокси с одним ключом и одним API для многих моделей. OpenRouter даёт один endpoint для сотен моделей и работает с OpenAI SDK как drop-in replacement через base URL `https://openrouter.ai/api/v1`. Модель в проекте меняется правкой конфигурации.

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

builder.Services.AddChatClient(inner) // возвращает ChatClientBuilder
    .UseOpenTelemetry();
```

`AsIChatClient()` превращает OpenAI `ChatClient` в `IChatClient` (пакет Microsoft.Extensions.AI.OpenAI). `AddChatClient` регистрирует его singleton-ом и возвращает builder для middleware.

Что ещё даёт шлюз:

- OpenRouter: массив `models` по приоритету; если первая модель вернула ошибку, запрос уходит следующей.
- Azure API Management: лимиты токенов на потребителя, метрики токенов, circuit breaker, semantic caching.

Цена шлюза: лишний сетевой hop, ещё один вендор видит ваши промпты, а падение шлюза отключает сразу все модели.

Senior-деталь: шлюз и `IChatClient` прячут разницу в API, но привязка к провайдеру остаётся в поведении. Reasoning-опции провайдер может молча проигнорировать, sampling-параметры новые модели Claude отвергают, а rerank API у OpenRouter просто нет.

## Pitfalls & Trade-offs

1. **`Temperature = 0` как гарантия детерминизма.** Eval или snapshot-тест даёт разные результаты в двух прогонах, и команда «чинит» промпт, который не был сломан. Детерминизм не гарантирован даже с `seed`; сравнивайте по нескольким прогонам.
2. **История чата без предела.** На 20-м ходу клиент заново шлёт 19 предыдущих. Цена хода растёт, пока Anthropic не вернёт 400 «prompt is too long». На endpoint с окном до 8k OpenRouter вместо ошибки молча вырежет середину диалога.
3. **Оценка токенов через `string.Length`.** Budget guard настроили на одной модели, потом перешли на Claude 4.7+, и тот же текст стал на ~30% длиннее в токенах. Число токенов зависит от языка и tokenizer; берите его из usage.
4. **Reasoning без замера.** Выигрыш: качество на многошаговых задачах. Цена: секунды задержки и output-токены там, где они не нужны (rerank: базовая линия 3.8 s против 2.9 s на Low при том же качестве). И обрезанные ответы, если лимит вывода не подняли.
5. **Самая большая модель по умолчанию.** Выигрыш: запас качества, который может не понадобиться. Цена: в 14 раз дороже за тот же результат 29/30.
6. **Шлюз посередине.** Выигрыш: один API и быстрая смена моделей. Цена: лишний hop, третья сторона видит данные, single point of failure. Если задан массив `models`, fallback OpenRouter по умолчанию срабатывает на любую ошибку, включая превышение контекста, и баг в вашем промпте превращается в тихий переход на другую модель.

## In Production

Учебный проект, разбор «мечт» (bucket list): пользователь пишет свободным текстом, куда хочет поехать, модель возвращает JSON. На длинных списках разбор иногда падал на невалидном JSON.

Причина: при `MaxOutputTokens = 400` ответ Claude обрывался на полуслове, потому что лимит включает скрытые «размышления» модели. Это же объяснило редкие сбои разбора поисковых запросов. Лимит подняли до 1000 в обоих разборщиках, после чего у Haiku было 0 сбоев на 40 мечтах и 0 на 426.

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

Проект исправил баг только подъёмом лимита. Проверка `ChatFinishReason.Length` — рекомендуемая защита сверху: следующий слишком длинный ввод даст понятную ошибку в логе, а не загадочный `JsonException`.

> [!warning] Unverified
> В проекте вызов идёт через OpenRouter и OpenAI-адаптер. `ChatFinishReason.Length` появится, только если OpenRouter вернёт `finish_reason: "length"` для моделей Claude. Это не проверено.

## Questions

> [!qard]- Что такое токен и почему стоимость и лимиты LLM считаются в токенах?
> Токен — слово, часть слова или знак из словаря модели; модель генерирует ответ по одному токену. Context window, лимит вывода и цена считаются в токенах, потому что модель работает именно с ними.
> Сколько токенов даёт текст, зависит от tokenizer, языка и типа контента; для английского правило — около 4 символов на токен.
> Поэтому расход берут из usage в ответе, а не из длины строки. При смене модели число токенов может вырасти (у Claude 4.7+ примерно на 30%).

> [!qard]- Чем temperature отличается от top\_p, и даёт ли temperature = 0 детерминированный ответ?
> Temperature меняет форму распределения: при низкой почти всегда побеждает самый вероятный токен, при высокой ответ разнообразнее. `top_p` отрезает хвост: выбор идёт только из токенов, которые вместе дают верхние p вероятности.
> OpenAI советует крутить один параметр, а не оба. Детерминизм не гарантирован даже с `seed`, это best effort, поэтому eval сравнивают по нескольким прогонам.
> Отдельно: на reasoning-моделях и Claude 4.7+ эти параметры надо убрать, иначе запрос может получить 400.

> [!qard]- Что делать, когда диалог не влезает в context window?
> API stateless: клиент каждый раз шлёт всю историю, и она вместе с ответом должна влезть в окно. При переполнении провайдер обычно возвращает ошибку; OpenRouter на маленьких окнах может молча вырезать середину.
> Окном управляет свой код: system prompt + последние N сообщений, summary старых ходов или RAG вместо всего каталога в промпте.
> Компромисс: обрезка теряет ранние факты, summary стоит отдельного вызова, RAG требует поиска. И длинный контекст сам снижает точность (context rot, lost in the middle).

> [!qard]- Как оценить стоимость LLM-фичи до запуска и какие рычаги её снижают?
> Цена вызова = input-токены × цена input + output-токены × цена output (за миллион токенов). Умножаем на вызовы за одно использование и на трафик; токены берём из usage на тестовом прогоне.
> Пример учебного проекта: AI-поиск ≈ \$0.001, стоимость растёт линейно с трафиком.
> Рычаги: модель меньше, короче промпт, лимит вывода, кэш, router без LLM, дневной бюджет. Каждый рычаг проверяют eval, иначе экономия оплачивается качеством.

> [!qard]- Когда включать reasoning mode, а когда это пустая трата?
> Reasoning полезен на многошаговой логике и планировании и не нужен на извлечении полей и классификации.
> Скрытые токены оплачиваются как output, занимают окно и входят в лимит вывода: они добавляют секунды и могут обрезать ответ.
> Решают по eval: в учебном проекте Low на rerank дал то же качество за 2.9 s вместо 3.8 s, а None был быстрее, но опустил качество к порогу.

> [!qard]- Зачем `IChatClient` и LLM gateway, и чем вы платите за эту абстракцию?
> `IChatClient` отвязывает код от провайдера и даёт pipeline middleware (телеметрия, кэш). Gateway вроде OpenRouter даёт один ключ и один API для многих моделей, fallback и смену модели через конфиг.
> Цена: лишний hop, ещё одна компания видит промпты, падение шлюза отключает все модели.
> Привязка к провайдеру остаётся в поведении: reasoning-опции маппятся best effort, sampling-параметры новые модели отвергают, части API (например, rerank) у шлюза может не быть.

## Related

- [[Tokenization]] — как BPE строит словарь и как считать токены в .NET.
- [[Sampling Parameters]] — top\_k, penalties, `seed`, logprobs.
- [[RAG and Grounding]] — как не отправлять весь каталог в промпт.
- [[Prompt Engineering and Structured Output]] — JSON schema, валидация и retry.
- [[AI Agents and Tool Calling]] — agent loop, лимиты шагов, router без LLM.
- [[LLM in Production]] — кэши, observability, бюджеты, деградация.
- [[LLM Security]] — PII и prompt injection.
- [[LLM Evaluation]] — golden sets и как мерили «то же качество».
- [[Embeddings and Vector Search]] — embeddings: другой тип модели.
- [[Model Adaptation and Self-Hosting]] — свои модели и fine-tuning.
- [[How LLMs Work]] — что внутри transformer.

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
