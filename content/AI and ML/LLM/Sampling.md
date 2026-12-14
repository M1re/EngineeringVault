---
publish: true
title: Sampling
created: 2026-12-07
modified: 2026-12-14T16:31:36.468Z
published: 2026-12-14T16:31:36.468Z
tags:
  - llm
  - ai-engineering
  - sampling
summary: "top_k, frequency и presence penalties, stop sequences, seed и logprobs: что делает каждая ручка sampling, что поддерживает каждый провайдер и почему неподдерживаемый параметр часто пропадает молча."
status: done
order: 4
prereqs:
  - "[[LLM Fundamentals]]"
  - "[[Tokenization]]"
---

> [!summary]
> Основы (temperature, top\_p, лимит вывода и finish reason `Length`) — в hub [[LLM Fundamentals]].
> Эта заметка — ручки после основ: top\_k, penalties, stop sequences, `seed` и пределы воспроизводимости, logprobs как сигнал уверенности.
> Параметр, который провайдер не поддерживает, часто пропадает молча: поведение фичи меняется при смене модели без единой ошибки.

## Sampling Chain and top\_k

Чем top\_k отличается от top\_p, и почему `TopK = 40` у одного провайдера работает, у другого молча пропадает, а у третьего даёт 400?

`Logits` — сырые оценки модели для каждого токена словаря до перевода в вероятности (softmax). Дальше три операции: temperature меняет форму распределения, фильтры top\_k и top\_p отрезают хвост маловероятных токенов, и из оставшихся один токен выбирается случайно. Порядок шагов зависит от провайдера; Gemini, например, документирует порядок top-K → top-P → temperature.

`top_k` оставляет k самых вероятных токенов. `top_p` оставляет столько токенов, сколько нужно, чтобы набрать вероятность p. Разница: k фиксирован, а `top_p` подстраивается под форму распределения. Иногда на шаге десятки разумных вариантов, иногда почти вся вероятность в одном токене. Маленький k на плоском шаге делает текст пресным, большой k на остром пускает в выбор слабых кандидатов (Holtzman et al.).

Что поддерживают API (на 2026-12):

| Параметр | OpenAI Chat Completions | Anthropic Messages | Gemini | `ChatOptions` |
|---|---|---|---|---|
| top\_k | — | 400 на Claude Opus 4.7+ и модели 5.x | `topK` | `TopK` |
| frequency / presence penalty | есть | — | есть | есть |
| stop | `stop` | `stop_sequences` | `stopSequences` | `StopSequences` |
| seed | beta | — | есть | `Seed` |
| logprobs | есть | — | есть | — |

Что станет с неподдерживаемым параметром, решает слой между кодом и моделью:

- **Microsoft.Extensions.AI.** Зависит от адаптера. OpenAI-адаптер `TopK` просто не отправляет и ошибку не бросает.
- **OpenRouter.** Неподдерживаемый параметр игнорируется. С `provider.require_parameters: true` запрос уходит только к провайдерам, которые поддерживают все его параметры.
- **Сам провайдер.** Anthropic на Claude Opus 4.7+ и модели 5.x отвечает на sampling-параметры 400. Gemini 3.6 Flash+ молча игнорирует `topK`, `topP` и `temperature`.

Учебный проект — AI-поиск по каталогу туров — ходит в Claude через OpenRouter. Из ручек этой заметки у Anthropic есть только stop sequences; penalties, `seed` и logprobs OpenRouter отбросит по дороге.

> [!warning] Unverified
> Для Claude 4.7 Opus OpenRouter документирует, что `temperature`, `top_p` и `top_k` молча игнорируются, а запрос успешен. Для Haiku 5.5 такого описания нет, поэтому неясно, что реально меняет `Temperature = 0` в проекте.

## Frequency and Presence Penalties

В дайджесте туров модель пятый раз пишет «незабываемый». Какой параметр крутить, и чем он навредит разборщику запросов, который отвечает JSON?

Penalty снижает шанс токена, который уже встречался в тексте. Это сдвиг вероятности, а не запрет.

- `presence_penalty` — одинаковый штраф, если токен встречался хоть раз.
- `frequency_penalty` — штраф растёт с каждым повтором.

У OpenAI оба от −2.0 до 2.0, по умолчанию 0. Отрицательные значения поощряют повтор.

Штраф считается по токенам, а не по смыслу ([[Tokenization]]). Синоним проходит без штрафа: «запоминающийся» — это другие токены. А в JSON повторяются ключи, названия городов и ID туров, и штраф получают именно они.

Правило: penalties уместны в длинном креативном тексте. В extraction, классификации, JSON и коде повтор и есть правильный ответ, поэтому там penalties = 0. Задавайте их в options конкретной задачи.

```csharp
// ❌ BAD: одни options на все вызовы — penalties достаются и разборщику запросов
var sharedOptions = new ChatOptions { FrequencyPenalty = 0.6f, PresencePenalty = 0.4f };
// ✅ GOOD: у каждой задачи свои options
var digestOptions = new ChatOptions { Temperature = 0.8f, FrequencyPenalty = 0.5f };
var parserOptions = new ChatOptions { Temperature = 0 }; // повтор ключей — норма JSON
```

`repetition_penalty` (vLLM, OpenRouter) — отдельный параметр со своей шкалой, по умолчанию 1.0. На Claude penalties нет вовсе; повторы там лечат промптом.

## Stop Sequences

Модель вернула finish reason `Stop`, проверка на `Length` прошла, а JSON всё равно оборван. Как?

Stop sequence — строка, на которой провайдер прекращает генерацию. У OpenAI сама строка в ответ не попадает.

Главная ловушка: у OpenAI и в `ChatFinishReason` «закончила сама» и «упёрлась в stop sequence» дают один и тот же `Stop`. Проверка `Length` такой обрыв не ловит. Anthropic их различает: `stop_reason: "stop_sequence"` против `"end_turn"`.

Где stop полезна: few-shot и completion-формат (остановиться перед следующим «Q:»), экономия output-токенов. Где опасна: строка, которая может встретиться внутри нормального ответа — `}`, `\n\n`, точка. `stop` есть не везде: в OpenAI Responses API его нет, reasoning-модели `o3` и `o4-mini` его не поддерживают. Для JSON правильный инструмент — schema ([[Prompt Engineering]]).

## Seed and Reproducibility

Поставили `Seed = 42` и `Temperature = 0`, а eval на тех же 50 запросах даёт то 41, то 43. Что сломано, и как тогда тестировать LLM-код?

`Seed` фиксирует только случайность выбора токена. Чтобы ответ повторился, сами logits тоже должны совпасть до бита, а они не всегда совпадают.

Почему, по разбору Thinking Machines Lab: сервер считает ваш запрос в батче с чужими, и размер батча зависит от нагрузки. При другом размере батча kernels складывают те же числа в другом порядке, а сложение floating-point неассоциативно. Logits выходят чуть другими. Если два кандидата были почти равны, выигрывает другой токен, и дальше идёт уже другой текст.

Вторая причина — смена конфигурации у провайдера; OpenAI показывает её через `system_fingerprint`.

Обещания слабые. OpenAI и Gemini: `seed` — best effort. У Anthropic `seed` нет.

Что делать вместо надежды на seed:

1. Unit-тесты бизнес-логики — без настоящей модели: fake `IChatClient` возвращает записанный ответ.
2. Eval — несколько прогонов и разброс, а не одна цифра ([[LLM Evaluation]]).
3. Логировать модель (`ChatResponse.ModelId`), параметры, seed, `system_fingerprint`.
4. Где нужен тот же ответ на тот же запрос — кэш ответа, а не seed ([[LLM Operations]]).

## Logprobs

Как понять, насколько модель уверена, что запрос — это поиск тура, а не вопрос в чат, не прося её «оценить уверенность от 1 до 10»?

`Logprob` — натуральный логарифм вероятности токена; `exp(logprob)` даёт вероятность. 0 — это 100%, −2.3 — примерно 10%. `top_logprobs` возвращает ещё несколько самых вероятных альтернатив на той же позиции.

Применения из OpenAI cookbook: уверенность классификации с порогом, самопроверка в retrieval Q\&A, autocomplete, подсветка неуверенных токенов.

Пределы. Logprob — вероятность токена, а не правильности ответа. У метки из нескольких токенов смотрят первый токен, поэтому метки делают различимыми по первому токену. Порог подбирают на своём eval и заново при смене модели. У Anthropic и на новейших моделях OpenAI logprobs нет.

```csharp
// Иллюстрация: классификатор «search / chat» на OpenAI-модели
var options = new ChatOptions
{
    MaxOutputTokens = 1, // нужен только первый токен метки
    RawRepresentationFactory = _ => new OpenAI.Chat.ChatCompletionOptions { IncludeLogProbabilities = true },
};
var response = await chat.GetResponseAsync(messages, options, ct);
var completion = (OpenAI.Chat.ChatCompletion)response.RawRepresentation!;
var first = completion.ContentTokenLogProbabilities[0];
double p = Math.Exp(first.LogProbability); // вероятность токена, не «уверенность в ответе»
string intent = p >= 0.9 ? first.Token.Trim() : "clarify"; // порог иллюстративный
```

## Pitfalls & Trade-offs

1. **Параметр молча пропал.** `Seed` и penalties заданы в `ChatOptions`, модель сменили с GPT на Claude через OpenRouter. Запрос успешен, параметры выброшены, поведение изменилось без ошибки. Выигрыш абстракции: модель меняется правкой конфига. Цена: не видно, какие ручки дошли до модели. Защита: `provider.require_parameters`, options по модели в конфиге, eval после смены модели.
2. **Penalties на структурированном выводе.** Общие options с `FrequencyPenalty` достались разборщику запросов, и повторные ключи и города штрафуются. Для extraction penalties = 0.
3. **`Seed` как гарантия в snapshot-тестах.** Тест «ответ совпадает со snapshot-ом» падает раз в неделю, команда добавляет ретраи. Нужны fake `IChatClient` и eval с несколькими прогонами.
4. **Logprobs как уверенность.** Выигрыш: дешёвый сигнал без второго вызова. Цена: порог не переносится между моделями, а у части провайдеров сигнала нет вовсе.

## In Production

Типичная ошибка. Разборщик запросов возвращает JSON фильтров. Разработчик добавил `StopSequences = ["}"]`, чтобы модель не дописывала пояснения после JSON, а код дописывает `}` обратно.

Как это ломается:

1. Плоский JSON работает: генерация встаёт на единственной `}`.
2. Запрос «Рим, в сентябре, на неделю» даёт вложенный объект `dates`.
3. Генерация встаёт на первой `}` — внутри `dates`. Код дописывает одну `}`, внешний объект не закрыт.
4. Finish reason — `Stop`, проверка `Length` молчит.
5. `JsonSerializer.Deserialize` бросает `JsonException`. Симптом: редкие ошибки только на запросах с датами при «успешном» finish reason.

```csharp
public sealed record QueryFilters(string? City, TravelDates? Dates);
public sealed record TravelDates(int? Month, int? DurationDays); // вложенный объект

// ❌ BAD: stop sequence режет вложенный JSON
var options = new ChatOptions { Temperature = 0, StopSequences = ["}"] };
var response = await chat.GetResponseAsync(messages, options, ct);
return JsonSerializer.Deserialize<QueryFilters>(response.Text + "}", JsonSerializerOptions.Web)!; // JsonException
```

```csharp
// ✅ GOOD: формат задаёт JSON schema, обрезку ловит проверка Length
var options = new ChatOptions
{
    MaxOutputTokens = 1000,
    ResponseFormat = ChatResponseFormat.ForJsonSchema<QueryFilters>(JsonSerializerOptions.Web),
};
var response = await chat.GetResponseAsync(messages, options, ct);
if (response.FinishReason == ChatFinishReason.Length)
    throw new InvalidOperationException("Query parsing output was truncated by MaxOutputTokens.");
return JsonSerializer.Deserialize<QueryFilters>(response.Text, JsonSerializerOptions.Web)!;
```

Правило: stop sequence — только строка, которая не может встретиться в нормальном ответе. Для JSON — schema, а не stop.

## Questions

> [!qard]- Чем top\_k отличается от top\_p и temperature?
> Temperature меняет форму распределения, top\_k оставляет k самых вероятных токенов, top\_p — токены, которые вместе набирают вероятность p. Фиксированный k плохо подходит каждому шагу: на плоском распределении он мал, на остром пускает слабых кандидатов.
> top\_k есть у Gemini и в `ChatOptions`, но не в OpenAI API, а новые Claude sampling-параметры не принимают.

> [!qard]- Чем frequency penalty отличается от presence penalty, и когда penalties вредят?
> Presence штрафует токен за сам факт появления, frequency — сильнее с каждым повтором.
> Штраф работает по токенам: синоним проходит, а повтор ключей JSON, городов и ID штрафуется. Поэтому penalties — для креативного текста, а для extraction и JSON они 0.

> [!qard]- Можно ли получить детерминированный ответ через `seed` и `temperature = 0`? Как тогда тестировать LLM-код?
> Нет: `seed` — best effort, у Anthropic его нет. Seed фиксирует только выбор, а logits плавают: размер батча на сервере меняет порядок сложения floating-point, и при близких кандидатах выигрывает другой токен.
> Тестируют так: unit-тесты с fake `IChatClient`, eval с несколькими прогонами, лог модели и параметров, кэш там, где нужен тот же ответ.

> [!qard]- Что такое logprobs и как по ним оценить уверенность классификатора?
> Logprob — логарифм вероятности токена; `exp(logprob)` даёт вероятность. Берут вероятность первого токена метки и сравнивают с порогом.
> Это вероятность токена, а не правильности ответа. Порог подбирают на своём eval и заново при смене модели; у Anthropic logprobs нет.

> [!qard]- Что происходит с неподдерживаемым параметром, когда вы работаете через `IChatClient` или LLM gateway?
> Зависит от слоя: OpenAI-адаптер не отправляет `TopK`, OpenRouter игнорирует параметр, Anthropic на Claude Opus 4.7+ и модели 5.x отвечает 400, Gemini 3.6 Flash+ молча игнорирует `topK`.
> Тихий вариант опаснее ошибки. Защита: `provider.require_parameters`, options по модели в конфиге, eval после смены модели.

## Related

- [[LLM Fundamentals]] — temperature, top\_p, лимит вывода, finish reason `Length`.
- [[Tokenization]] — почему penalties и logprobs работают по токенам.
- [[Prompt Engineering]] — JSON schema вместо stop sequences, повторы через промпт.
- [[LLM Evaluation]] — несколько прогонов и шум eval.
- [[LLM Operations]] — кэш ответов, observability.
- [[LLM Internals]] — откуда берутся logits.
- [[AI Agents]] — router и классификация намерения.

## References

- OpenAI — Chat Completions API reference: https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
- OpenAI — Responses API reference: https://developers.openai.com/api/reference/resources/responses/methods/create
- OpenAI — Latest model guide: https://developers.openai.com/api/docs/guides/latest-model
- OpenAI Cookbook — Using logprobs: https://developers.openai.com/cookbook/examples/using\_logprobs
- Anthropic — Messages API reference: https://platform.claude.com/docs/en/api/messages
- Anthropic — Handling stop reasons: https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons
- Anthropic — Claude Opus 5.5 migration guide: https://platform.claude.com/docs/en/models/opus-5-5/migration-guide
- Anthropic — Claude Haiku 5.5 migration guide: https://platform.claude.com/docs/en/models/haiku-5-5/migration-guide
- Google — Gemini API generateContent reference: https://aistudio.google.com/api-reference/generate-content
- Google Cloud — Vertex AI content generation parameters: https://docs.cloud.google.com/vertex-ai/generative-ai/docs/multimodal/content-generation-parameters
- OpenRouter — API parameters: https://openrouter.ai/docs/api-reference/parameters
- OpenRouter — API overview: https://openrouter.ai/docs/api-reference/overview
- OpenRouter — Provider selection: https://openrouter.ai/docs/guides/routing/provider-selection
- OpenRouter — Claude 4.7 migration: https://openrouter.ai/docs/cookbook/evaluate-and-optimize/model-migrations/claude-4-7
- Microsoft Learn — ChatOptions: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatoptions
- Microsoft Learn — ChatFinishReason.Stop: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatfinishreason.stop
- Microsoft Learn — ChatResponseFormat.ForJsonSchema: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatresponseformat.forjsonschema
- dotnet/extensions — OpenAIChatClient.cs: https://github.com/dotnet/extensions/blob/main/src/Libraries/Microsoft.Extensions.AI.OpenAI/OpenAIChatClient.cs
- openai-dotnet — ChatCompletionOptions.cs: https://github.com/openai/openai-dotnet/blob/main/OpenAI/src/Custom/Chat/ChatCompletionOptions.cs
- vLLM — SamplingParams: https://docs.vllm.ai/en/latest/api/vllm/sampling\_params/
- Thinking Machines Lab — Defeating Nondeterminism in LLM Inference (2025): https://thinkingmachines.ai/blog/defeating-nondeterminism-in-llm-inference/
- Holtzman et al., 2019 — The Curious Case of Neural Text Degeneration: https://arxiv.org/abs/1904.09751
