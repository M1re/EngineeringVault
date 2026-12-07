---
publish: true
title: Sampling Parameters
created: 2026-12-07
modified: 2026-12-07T14:44:31.194Z
published: 2026-12-07T14:44:31.194Z
tags:
  - llm
  - ai-engineering
  - sampling
summary: "top_k, frequency и presence penalties, stop sequences, seed и logprobs: что делает каждая ручка sampling, что поддерживает каждый провайдер и почему неподдерживаемый параметр часто пропадает молча."
status: done
---

> [!summary]
> Основы (temperature и top\_p, `temperature = 0` не даёт одинаковый ответ, лимит вывода и finish reason `Length`, запрет sampling-параметров на reasoning-моделях и Claude 4.7+) — в hub [[LLM Fundamentals]].
> Эта заметка — что спрашивают после основ: top\_k и порядок фильтров, penalties, stop sequences, `seed` и пределы воспроизводимости, logprobs как сигнал уверенности и что поддерживает каждый провайдер.
> Параметр, который провайдер не поддерживает, часто пропадает молча: поведение фичи меняется при смене модели без единой ошибки.

## Sampling Chain and top\_k

Чем top\_k отличается от top\_p, и почему один и тот же `ChatOptions` с `TopK = 40` у одного провайдера работает, у другого молча пропадает, а у третьего даёт 400?

На каждом шаге модель выдаёт вероятность для каждого токена словаря, и sampling выбирает из них один. Temperature и `top_p` разобраны в hub [[LLM Fundamentals]].

`Logits` — сырые оценки модели для каждого токена до перевода в вероятности (softmax). Дальше три операции: temperature меняет форму распределения, фильтры top\_k и top\_p отрезают хвост маловероятных токенов, и из оставшихся один токен выбирается случайно.

Порядок шагов зависит от провайдера и движка. Явно его документирует Google для Gemini: сначала берутся top-K самых вероятных токенов, затем они фильтруются по top-P, затем финальный токен выбирается с temperature.

`top_k` оставляет k самых вероятных токенов и отбрасывает остальные (так генерировали, например, Fan et al. 2018, с k = 10).

Разница с `top_p`: k фиксирован, а `top_p` подстраивает число кандидатов под форму распределения. Holtzman et al. объясняют, почему фиксированный k не подходит каждому шагу. Иногда голова распределения плоская на десятки и сотни разумных вариантов, а иногда почти вся вероятность сидит в одном или нескольких токенах. Маленький k на плоском шаге делает текст пресным, большой k на остром шаге пускает в выбор слабых кандидатов.

Что поддерживает каждый API (на 2026-12; «—» значит «в списке параметров нет»):

| Параметр | Что делает | OpenAI Chat Completions | OpenAI Responses | Anthropic Messages | Gemini | `ChatOptions` |
|---|---|---|---|---|---|---|
| top\_k | оставить k лучших токенов | — | — | — ; на Claude 4.7+ (включая Haiku 5.5) даёт 400 | `topK`, на 3.6 Flash+ молча игнорируется | `TopK` |
| frequency penalty | штраф растёт с числом повторов | `frequency_penalty` | — | — | `frequencyPenalty` | `FrequencyPenalty` |
| presence penalty | штраф за любое появление | `presence_penalty` | — | — | `presencePenalty` | `PresencePenalty` |
| stop | остановиться на строке | `stop`, до 4 строк | — | `stop_sequences` | `stopSequences`, до 5 строк | `StopSequences` |
| seed | зафиксировать случайность выбора | `seed`, beta | — | — | `seed` | `Seed` |
| logprobs | вернуть вероятности токенов | `logprobs`, `top_logprobs` | `top_logprobs` + `include` | — | `responseLogprobs`, `logprobs` | — |

Что станет с параметром, который модель не понимает, решает слой между вашим кодом и моделью:

- **Microsoft.Extensions.AI.** Общего правила документация не даёт: реализация лишь «might convert» options в своё представление. OpenAI-адаптер, например, `TopK` просто не отправляет и ошибку не бросает. Поведение своего адаптера проверяйте по его исходнику. Параметр без typed-свойства передают через `RawRepresentationFactory`, которая возвращает options-объект самого провайдера.
- **OpenRouter.** Параметр, который выбранная модель не поддерживает, игнорируется, остальные уходят в API модели. С `provider.require_parameters: true` запрос уходит только к провайдерам, которые поддерживают все его параметры.
- **Сам провайдер.** Anthropic на Claude 4.7 и новее (Sonnet 5, Opus 5.5, Haiku 5.5) отвечает на sampling-параметры 400. Gemini 3.6 Flash и новее молча игнорирует `topK`, `topP` и `temperature`.

Учебный проект — AI-поиск по небольшому каталогу экскурсионных туров (.NET, Microsoft.Extensions.AI, pgvector) — ходит в Claude Haiku 5.5 через OpenRouter. Из ручек этой заметки в списке параметров Anthropic Messages есть только stop sequences. Penalties, `seed` и logprobs OpenRouter по общему правилу отбросит по дороге.

> [!warning] Unverified
> Для Claude 4.7 Opus OpenRouter документирует: `temperature`, `top_p` и `top_k` молча игнорируются, а запрос успешен. Для Haiku 5.5 такого описания нет. Вопрос из [[LLM Fundamentals]], что `Temperature = 0` реально меняет в проекте, остаётся открытым.

## Frequency and Presence Penalties

В дайджесте туров модель пятый раз пишет «незабываемый». Какой параметр крутить, и чем тот же параметр может навредить разборщику запросов, который отвечает JSON?

Penalty снижает шанс токена, который уже встречался в тексте. Это сдвиг вероятности, а не запрет: Gemini, например, применяет штраф к logprobs следующего токена.

| | `presence_penalty` | `frequency_penalty` |
|---|---|---|
| Что учитывает | встречался ли токен хоть раз | сколько раз токен встретился |
| Размер штрафа | одинаковый при любом числе повторов | растёт с каждым повтором |

Так их описывают OpenAI, Gemini и OpenRouter. У OpenAI оба параметра от −2.0 до 2.0, по умолчанию 0. Отрицательные значения поощряют повтор. Gemini предупреждает: большой отрицательный frequency penalty заставляет модель повторять частый токен, пока не кончится `max_output_tokens`.

Штраф считается по токенам, а не по словам и не по смыслу (см. [[Tokenization]]). Из этого определения следуют два вывода. Синоним проходит без штрафа: «запоминающийся» — это другие токены, чем «незабываемый». А в JSON повторяются ключи, названия городов и ID туров, и штраф получают именно они.

Отсюда правило: penalties уместны в длинном креативном тексте (дайджест, описание тура). В extraction, классификации, JSON и коде повтор ключей и терминов и есть правильный ответ, поэтому там penalties = 0. Задавайте их в options конкретной задачи, а не в общих options по умолчанию.

```csharp
// Иллюстрация, не код проекта; значения подбирают на своём eval
// ❌ BAD: одни options на все вызовы — penalties достаются и разборщику запросов
var sharedOptions = new ChatOptions { FrequencyPenalty = 0.6f, PresencePenalty = 0.4f };
// ✅ GOOD: у каждой задачи свои options
var digestOptions = new ChatOptions { Temperature = 0.8f, FrequencyPenalty = 0.5f };
// парсеру penalties вредны: повтор ключей и названий городов — норма JSON
var parserOptions = new ChatOptions { Temperature = 0 };
```

Не путайте с `repetition_penalty` (vLLM, OpenRouter): это отдельный параметр со своей шкалой, по умолчанию 1.0. На Claude penalties нет вовсе; повторы там лечат промптом ([[Prompt Engineering and Structured Output]]).

## Stop Sequences

Модель вернула finish reason `Stop`, проверка на `Length` из hub прошла, а JSON всё равно оборван. Как?

Stop sequence — строка, на которой провайдер прекращает генерацию. У OpenAI сама строка в ответ не попадает. Anthropic возвращает сработавшую строку в отдельном поле `stop_sequence`. Лимиты: OpenAI — до 4 строк, Gemini — до 5. Gemini (Vertex) режет ответ на первом вхождении строки, и строки чувствительны к регистру.

| API | Параметр | Модель закончила сама | Сработала stop sequence |
|---|---|---|---|
| OpenAI Chat Completions | `stop` | `finish_reason: "stop"` | тот же `"stop"` (см. hub) |
| Anthropic Messages | `stop_sequences` | `stop_reason: "end_turn"` | `stop_reason: "stop_sequence"` + поле `stop_sequence` |
| Microsoft.Extensions.AI | `StopSequences` | `ChatFinishReason.Stop` | тот же `ChatFinishReason.Stop` |

Главное следствие: у OpenAI и в `ChatFinishReason` «закончила сама» и «упёрлась в stop sequence» неразличимы. Проверка `Length` из hub обрыв по stop sequence не ловит. Anthropic их различает.

Где stop sequence полезна: completion-формат и few-shot (остановиться перед следующим «Q:»), обрезка хвоста после разделителя, экономия output-токенов. Где опасна: строка, которая может встретиться внутри нормального ответа — `}`, `\n\n`, точка.

Senior-деталь: `stop` есть не везде. OpenAI пишет, что `stop` не поддерживается reasoning-моделями `o3` и `o4-mini`, а в Responses API такого параметра нет вовсе. Для JSON правильный инструмент — structured output по JSON schema (см. [[Prompt Engineering and Structured Output]]); как stop ломает JSON, разобрано в In Production.

## Seed and Reproducibility

Поставили `Seed = 42` и `Temperature = 0`, а eval на тех же 50 запросах даёт 41 из 50, потом 43 из 50. Что сломано, и как тогда тестировать LLM-код?

`Seed` — начальное значение генератора случайных чисел для шага выбора токена. Он фиксирует только случайность выбора: hub уже говорит, что у OpenAI это best effort ([[LLM Fundamentals]]). Чтобы ответ повторился, сами logits тоже должны совпасть до бита, а они не всегда совпадают.

Почему два одинаковых запроса дают разные logits, по разбору Thinking Machines Lab:

1. Сервер считает ваш запрос в одном батче с чужими. Размер батча зависит от нагрузки, а нагрузка меняется непредсказуемо.
2. Kernels без batch invariance при другом размере батча складывают те же числа в другом порядке.
3. Сложение floating-point неассоциативно: другой порядок сложения даёт другой результат.
4. Logits выходят чуть другими. Если два кандидата были почти равны, выигрывает другой токен, и дальше модель продолжает уже другой текст.

Поэтому даже при temperature 0 API на практике недетерминированы. Вторая причина — смена конфигурации у провайдера. OpenAI возвращает `system_fingerprint`: вместе с `seed` он показывает, когда изменения бэкенда могли повлиять на детерминизм.

Обещания провайдеров слабые. OpenAI: `seed` в beta, best effort, «Determinism is not guaranteed». Gemini: с фиксированным `seed` — best effort вернуть тот же ответ. OpenRouter: для некоторых моделей детерминизм не гарантирован. У Anthropic `seed` нет, а `temperature = 0` и на прежних моделях не гарантировал одинаковых ответов. `ChatOptions.Seed` — `long?`, но на Claude в учебном проекте его некому принять.

Что делает senior вместо надежды на seed:

1. Unit-тесты бизнес-логики идут без настоящей модели: fake `IChatClient` возвращает записанный ответ.
2. Eval — несколько прогонов и разброс, а не одна цифра. «Промпт v2 лучше» — только если разница больше шума (см. [[LLM Evaluation]]).
3. Логируйте всё, что влияет на ответ: модель из ответа (`ChatResponse.ModelId`), параметры, seed, `system_fingerprint`.
4. Где пользователь должен получить тот же ответ на тот же запрос, нужен кэш ответа, а не seed (см. [[LLM in Production]]).

## Logprobs

Как понять, насколько модель уверена, что запрос — это поиск тура, а не вопрос в чат, не прося её «оценить уверенность от 1 до 10»?

`Logprob` — натуральный логарифм вероятности токена. Вероятность получают через `exp(logprob)`: 0 → 100%, −0.1 ≈ 90%, −2.3 ≈ 10%. `top_logprobs` — ещё до N самых вероятных альтернатив на той же позиции; у OpenAI N от 0 до 20, и параметр требует `logprobs: true`.

Кто отдаёт logprobs, видно в таблице выше. Две детали сверх неё. В OpenAI Responses API logprobs включают значением `message.output_text.logprobs` в `include`; на новейших моделях OpenAI гайд велит убрать `logprobs` и `top_logprobs` из запросов. В `ChatOptions` typed-свойства нет: с OpenAI-адаптером объект `ChatCompletionOptions` из `RawRepresentationFactory` становится основой запроса, а `RawRepresentation` ответа — это OpenAI `ChatCompletion`.

OpenAI cookbook перечисляет применения: уверенность классификации с порогом, самопроверка в retrieval Q\&A, autocomplete, подсветка токенов, perplexity как общая уверенность в результате. Сумма logprobs токенов после `exp` даёт совместную вероятность всей последовательности.

Пределы — наш инженерный вывод, не текст документации. Logprob — вероятность токена, а не правильности ответа. У метки из нескольких токенов смотрят первый токен, поэтому метки делают различимыми по первому токену. Logprobs не откалиброваны под вашу задачу: порог подбирают на своём eval и подбирают заново при смене модели.

```csharp
// Иллюстрация, не код проекта: в проекте router на правилах, а Claude logprobs не отдаёт.
// Классификатор «search / chat» на OpenAI-модели. Тело метода; chat, messages, ct объявлены снаружи.
var options = new ChatOptions
{
    MaxOutputTokens = 1, // нужен только первый токен метки
    RawRepresentationFactory = _ => new OpenAI.Chat.ChatCompletionOptions { IncludeLogProbabilities = true },
};
var response = await chat.GetResponseAsync(messages, options, ct);

var completion = (OpenAI.Chat.ChatCompletion)response.RawRepresentation!;
var first = completion.ContentTokenLogProbabilities[0];
double p = Math.Exp(first.LogProbability); // вероятность первого токена метки, не «уверенность в ответе»

// 0.9 — иллюстративный порог: подбирать на своём eval
string intent = p >= 0.9 ? first.Token.Trim() : "clarify";
```

## Pitfalls & Trade-offs

1. **Параметр молча пропал.** `Seed` и penalties заданы в `ChatOptions`, модель сменили с GPT на Claude через OpenRouter. Запрос успешен, параметры выброшены по дороге, поведение фичи изменилось без ошибки. Выигрыш абстракции (`IChatClient`, шлюз): модель меняется правкой конфига. Цена: не видно, какие ручки дошли до модели. Что делать: `provider.require_parameters`, options по модели в конфиге, eval после смены модели.
2. **Penalties на структурированном выводе.** Общие options с `FrequencyPenalty` достались разборщику запросов. Повторные ключи и названия городов тоже штрафуются, так что по определению штрафа модель будет склонна их искажать (наш вывод из механики, не замер). Для extraction penalties = 0.
3. **`Seed` как гарантия в snapshot-тестах.** Тест «ответ модели совпадает со снимком» падает раз в неделю, команда добавляет ретраи. Нужны fake `IChatClient` для unit-тестов и eval с несколькими прогонами для качества.
4. **Logprobs как уверенность.** Выигрыш: дешёвый сигнал уверенности без второго вызова. Цена: порог, подобранный на одной модели, не переносится на другую, а на Claude и новейших моделях OpenAI сигнала нет вовсе. Фича привязывает вас к провайдеру.

## In Production

Типичная ошибка, не код проекта. Разборщик поисковых запросов возвращает JSON фильтров. Разработчик добавил `StopSequences = ["}"]`, чтобы модель не дописывала пояснения после JSON и не тратила токены. Сама `}` в ответ не попадает, поэтому код дописывает её обратно.

Как это ломается, по шагам:

1. Простые запросы дают плоский JSON: генерация встаёт на единственной `}`, код дописывает её, и всё работает.
2. Запрос «Рим, в сентябре, на неделю» даёт вложенный объект: `{"city":"Rome","dates":{"month":9,"durationDays":7}}`.
3. Генерация встаёт на первой `}` — внутри `dates`. Код дописывает одну `}`, и текст кончается на `"durationDays":7}`: внешний объект не закрыт.
4. Finish reason — `Stop`, поэтому проверка `Length` из hub молчит.
5. `JsonSerializer.Deserialize` бросает `JsonException`. Симптом: редкие ошибки только на запросах с датами, при «успешном» finish reason.

```csharp
public sealed record QueryFilters(string? City, TravelDates? Dates);
public sealed record TravelDates(int? Month, int? DurationDays); // вложенный объект

// ❌ BAD: тело метода; chat, messages, ct объявлены снаружи
var options = new ChatOptions { Temperature = 0, StopSequences = ["}"] }; // ❌ режет вложенный JSON
var response = await chat.GetResponseAsync(messages, options, ct);
return JsonSerializer.Deserialize<QueryFilters>(response.Text + "}", JsonSerializerOptions.Web)!; // JsonException
```

```csharp
// ✅ GOOD: тело метода; stop sequence убрана, формат задаёт JSON schema
var options = new ChatOptions
{
    Temperature = 0,
    MaxOutputTokens = 1000,
    ResponseFormat = ChatResponseFormat.ForJsonSchema<QueryFilters>(JsonSerializerOptions.Web), // ✅
};
var response = await chat.GetResponseAsync(messages, options, ct);
if (response.FinishReason == ChatFinishReason.Length)
    throw new InvalidOperationException("Query parsing output was truncated by MaxOutputTokens.");
return JsonSerializer.Deserialize<QueryFilters>(response.Text, JsonSerializerOptions.Web)!;
```

`ChatResponseFormat.ForJsonSchema<T>` строит schema из типа, а `ChatOptions.ResponseFormat` передаёт её провайдеру. Правило: stop sequence — только строка, которая не может встретиться в нормальном ответе. Для JSON — schema, а не stop.

## Questions

> [!qard]- Чем top\_k отличается от top\_p и temperature, и почему у одних провайдеров top\_k есть, а у других нет?
> Temperature меняет форму распределения, top\_k оставляет k самых вероятных токенов, top\_p — токены, которые вместе дают верхние p вероятности. Фиксированный k плохо подходит каждому шагу: на плоском распределении он мал, на остром пускает слабых кандидатов.
> top\_k есть у Gemini и в `ChatOptions`, но не в OpenAI API, а новые Claude sampling-параметры не принимают. Порядок фильтров зависит от движка; явно его документирует Gemini.

> [!qard]- Чем frequency penalty отличается от presence penalty, и когда penalties вредят?
> Presence штрафует токен за сам факт появления, frequency — сильнее с каждым повтором. У OpenAI оба от −2 до 2, по умолчанию 0.
> Штраф работает по токенам: синоним проходит, а повтор ключей JSON, городов и ID штрафуется. Поэтому penalties — для креативного текста, а для extraction, JSON и кода они 0.

> [!qard]- Как работают stop sequences, и почему finish reason `Stop` не значит, что ответ полный?
> Генерация прекращается на строке; у OpenAI сама строка в ответ не попадает. OpenAI и `ChatFinishReason` возвращают один `Stop` и для естественного конца, и для stop sequence; Anthropic различает их через `stop_reason: "stop_sequence"`.
> Поэтому `}` как stop обрежет вложенный JSON при «чистом» finish reason. Для JSON — structured output по schema.

> [!qard]- Можно ли получить детерминированный ответ LLM через `seed` и `temperature = 0`? Если нет, как тестировать LLM-код?
> Нет: `seed` у OpenAI и Gemini — best effort, у Anthropic его нет. Seed фиксирует только случайный выбор, а logits плавают: размер батча на сервере меняет порядок сложения floating-point, и при близких кандидатах выигрывает другой токен.
> Тестируют так: unit-тесты с fake `IChatClient`, eval с несколькими прогонами и сравнением с шумом, лог модели и параметров, кэш там, где нужен тот же ответ.

> [!qard]- Что такое logprobs и как по ним оценить уверенность классификатора? Какие у этого ограничения?
> Logprob — логарифм вероятности токена; `exp(logprob)` даёт вероятность. Для классификатора берут вероятность первого токена метки и сравнивают с порогом.
> Это вероятность токена, а не правильности ответа; порог подбирают на своём eval и заново при смене модели. Logprobs нет у Anthropic и на новейших моделях OpenAI.

> [!qard]- Что происходит с параметром, который модель не поддерживает, когда вы работаете через `IChatClient` или LLM gateway?
> Зависит от слоя. OpenAI-адаптер Microsoft.Extensions.AI `TopK` не отправляет, OpenRouter игнорирует неподдерживаемый параметр, Anthropic на Claude 4.7+ отвечает 400, Gemini 3.6 Flash+ молча игнорирует `topK`.
> Тихий вариант опаснее ошибки. Защита: `provider.require_parameters` у OpenRouter, options по модели в конфиге, eval после каждой смены модели.

## Related

- [[LLM Fundamentals]] — temperature, top\_p, лимит вывода, finish reason `Length`.
- [[Tokenization]] — почему penalties и logprobs работают по токенам.
- [[Prompt Engineering and Structured Output]] — JSON schema вместо stop sequences, повторы через промпт.
- [[LLM Evaluation]] — несколько прогонов и шум eval.
- [[LLM in Production]] — кэш ответов, observability.
- [[How LLMs Work]] — откуда берутся logits.
- [[AI Agents and Tool Calling]] — router и классификация намерения.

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
- Fan et al., 2018 — Hierarchical Neural Story Generation: https://arxiv.org/abs/1805.04833
- Holtzman et al., 2019 — The Curious Case of Neural Text Degeneration: https://arxiv.org/abs/1904.09751
