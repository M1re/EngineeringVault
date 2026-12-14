---
publish: true
title: Prompt Engineering
created: 2026-12-07
modified: 2026-12-14T16:30:47.346Z
published: 2026-12-14T16:30:47.346Z
tags:
  - llm
  - ai-engineering
  - prompt-engineering
  - structured-output
summary: Как разложить промпт по ролям, получить от LLM JSON по схеме через constrained decoding, проверить его кодом с одним retry, версионировать промпт как код и не сломать prompt caching.
status: done
order: 5
prereqs:
  - "[[LLM Fundamentals]]"
---

> [!summary]
> Промпт — это код: system prompt держит стабильные правила, user message несёт только ввод пользователя, а ответ приходит JSON-ом по схеме.
> Схема гарантирует форму ответа, но не правильность значений. Поэтому код проверяет значения и делает один retry с текстом ошибки.
> Промпт версионируют и проверяют eval-ом, а его раскладка решает, сработает ли prompt caching и сколько стоит вызов.

## Prompt Anatomy

Что класть в system prompt, а что в user message?

Chat-запрос — это список сообщений, у каждого своя роль:

- `system` — стабильные правила задачи. У новых моделей OpenAI эта роль называется `developer`, у Anthropic это top-level параметр `system`.
- `user` — переменный ввод: то, что набрал пользователь.
- `assistant` — прошлые ответы модели.

Учебный проект — AI-поиск по небольшому каталогу экскурсионных туров (.NET, Microsoft.Extensions.AI). Его system prompt описывает поля фильтров, правила для пограничных случаев и закрытые списки стран и тем каталога.

Текст пользователя — недоверенные данные. Фраза «ignore the rules above», вклеенная в правила, выглядит для модели как ещё одно правило. Поэтому запрос идёт отдельным `User`-сообщением. Атаки такого рода — в [[LLM Security]].

Советы вендоров: писать явно, какой нужен результат, и объяснять причину правила. Говорить, что делать, а не чего не делать. Разделять части промпта XML-тегами вроде `<instructions>` и `<input>`.

```csharp
// ❌ BAD: запрос склеен с правилами, модель не видит границы между ними
List<ChatMessage> bad = [new(ChatRole.System, $"{rules}\nRequest: {query}")];
// ✅ GOOD: правила и запрос в разных сообщениях
List<ChatMessage> good =
[
    new(ChatRole.System, rules),
    new(ChatRole.User, query), // текст пользователя: данные, а не правила
];
```

## Few-Shot Examples

Модель упорно превращает «relaxed tour» в фильтр активности. Дописать правило или дать пример?

Zero-shot — промпт только с инструкциями. Few-shot — инструкции плюс несколько пар «вход → ожидаемый выход». Anthropic называет примеры одним из самых надёжных способов задать формат ответа. Совет: 3–5 разных примеров, которые покрывают пограничные случаи, каждый в теге `<example>`.

Цена — input-токены в каждом вызове. И риск копирования: если во всех примерах Португалия, модель тянет её туда, где её нет.

```text
<example>
Input: "a relaxed week in Portugal in September"
Output: {"countries":["Portugal"],"areas":[],"topics":["Leisure"],"minEffort":null,"maxEffort":null,"priceCap":null,"durationMinDays":7,"durationMaxDays":7,"month":9}
</example>
```

Проект решил «relaxed» правилом, а не примером: активность ставится только при явном пределе, описательные слова идут в темы. В обоих случаях правку проверяет eval на наборе запросов, а не одна ручная попытка.

«Think step by step» помогал старым моделям. Reasoning-модели рассуждают сами, и OpenAI называет такие подсказки ненужными. Другие приёмы — в [[Prompt Techniques]].

## Structured Output Modes

Чем «ответь в JSON» в промпте отличается от structured outputs по схеме?

| Режим | Как включить | Что гарантировано | Что всё ещё ломается |
|---|---|---|---|
| Только промпт | «Answer with the JSON object only.» | ничего | markdown-обёртка, лишняя фраза, пропущенное поле |
| JSON mode | OpenAI `response_format: {"type": "json_object"}` | валидный JSON | форма: схемы нет |
| Schema mode | OpenAI `json_schema` со `strict: true`; Anthropic `output_config.format` | ответ соответствует схеме | значения, отказ, обрезка |

JSON mode у OpenAI — более старый способ. Модель надо явно попросить JSON: если слова «JSON» нет нигде в контексте, API вернёт ошибку.

Strict-режим принимает только подмножество JSON Schema. У OpenAI все поля обязательны, а «нет значения» — union с `null`. У Anthropic нет `oneOf`, `minimum`/`maximum` и длин строк, а неподдерживаемая конструкция даёт 400.

Schema mode не гарантирует правильных значений, ответа при отказе и полного ответа. При отказе Anthropic возвращает `stop_reason: "refusal"` с HTTP 200, и вызов оплачен. При обрезке по `max_tokens` JSON неполный ([[LLM Fundamentals]]).

## Constrained Decoding

Модель просто предсказывает следующий токен. Как провайдер может гарантировать, что ответ пройдёт по схеме?

На каждом шаге модель выдаёт logits — оценку для каждого токена словаря, а sampling выбирает один ([[Sampling]]). Constrained decoding встаёт между ними. Схема компилируется в грамматику. По состоянию парсера движок запрещает токены, которые сделали бы ответ невалидным: они получают нулевую вероятность до sampling. Модель не меняется, меняется только выбор.

Маска не делает модель умнее. Если модель «хотела» токен вне грамматики, маска возьмёт лучший из разрешённых. Ответ будет валидным, но может оказаться бессмысленным.

Цена приходит в трёх местах:

1. **Компиляция** каждой новой схемы. У OpenAI первый запрос с новой схемой медленнее, Anthropic кэширует грамматику на 24 часа с последнего использования. Схема, которая меняется на каждый запрос (enum из живых данных), каждый раз платит компиляцию.
2. **Лимиты сложности.** Каждое optional-поле примерно удваивает часть пространства состояний грамматики. У Anthropic лимит — 24 optional-параметра на запрос по всем strict-схемам вместе. Есть и внутренний лимит на размер грамматики: за ним 400 «Schema is too complex for compilation», даже если 24 не превышено. Рекурсивные схемы Anthropic не поддерживает.
3. **Качество.** Tam et al. 2024 сообщают о падении reasoning при ограничениях формата, dottxt (вендор Outlines) оспаривает их постановку. Спор открыт, решает ваш eval.

Порядок полей — это порядок генерации. Короткое обоснование перед вердиктом даёт модели место подумать. Не называйте это поле `reasoning`: у Anthropic это может дать отказ `reasoning_extraction`.

```csharp
// ❌ BAD: вердикт генерируется первым, обоснование потом подгоняется под него
public sealed record TourFitVerdict(bool Fits, string Justification);
// ✅ GOOD: сначала причина, потом вердикт
public sealed record TourFitVerdict(string Justification, bool Fits);
```

На своей модели то же дают open-source движки. vLLM принимает `response_format` с `json_schema` (backends `xgrammar`, `guidance`, `outlines`), llama.cpp — грамматику GBNF. Клиент на .NET тот же `IChatClient`, меняется только endpoint ([[Model Adaptation#Model Serving]]).

## Validation and Retry

Модель вернула валидный JSON, но в нём страна, которой нет в каталоге. Что делает код?

`GetResponseAsync<T>` из Microsoft.Extensions.AI строит JSON-схему из `T`, передаёт её провайдеру как формат ответа и возвращает `ChatResponse<T>`. Если JSON нет или он не десериализуется, `Result` бросает исключение, а `TryGetResult` возвращает `false`. Для retry берите `TryGetResult`: плохой ответ здесь — ожидаемый исход.

```csharp
public sealed record TourSearchFilters(
    string[] Countries, string[] Areas, string[] Topics,
    int? MinEffort, int? MaxEffort, decimal? PriceCap,
    int? DurationMinDays, int? DurationMaxDays, int? Month);
```

Проектируя `T`, держите объект на верхнем уровне. Nullable-поля означают «пользователь это не упомянул».

Сбои бывают трёх классов:

1. **Transport:** 429, 5xx, timeout. Код ждёт и повторяет вызов, попытку разбора это не тратит.
2. **Format:** `TryGetResult` вернул `false`.
3. **Semantics:** JSON валиден, значения нет: неизвестная тема, `DurationMinDays > DurationMaxDays`, страна вне каталога. Это ловит только код. Иногда это сигнал: континент вне каталога значит «таких туров нет», и этот ответ выдаёт код, а не модель.

Retry с обратной связью (repair loop) дописывает причину отказа новым `User`-сообщением. Слепой повтор даёт модели тот же вход и, скорее всего, ту же ошибку. Правила:

1. Не больше двух попыток. Дальше ошибка уходит вызывающему коду, и он деградирует ([[LLM Operations]]).
2. Обрезанный ответ не повторяют с тем же лимитом.
3. В свой кэш ответов попадают только ответы, прошедшие проверку.

```csharp
// validator сверяет значения с каталогом и возвращает текст ошибки или null
for (var attempt = 1; attempt <= 2; attempt++)
{
    var response = await chat.GetResponseAsync<TourSearchFilters>(messages, options, cancellationToken: ct);
    if (response.FinishReason == ChatFinishReason.Length)
        return null; // обрезка: тот же лимит даст тот же обрыв
    string? error = response.TryGetResult(out var filters) && filters is not null
        ? validator.Validate(filters)
        : "the answer does not match the JSON schema";
    if (error is null)
        return filters;
    // вторая попытка видит, что было не так
    messages.Add(new ChatMessage(ChatRole.User,
        $"Your previous answer was rejected: {error}. Fix it and answer with the JSON object only."));
}
return null; // что показать, решает вызывающий код
```

## Prompt Versioning

Кто-то поправил одно слово в промпте, и качество поиска упало. Как это заметить и откатить?

Промпт меняет поведение системы так же, как код. Значит, у него есть версия, ревью и тест, а тестом служит eval.

- Один файл на версию в репозитории (`query-parsing.v2.md`), в начале changelog с метриками до и после. Активную версию выбирает конфигурация. Выпущенную версию не правят.
- Версия пишется в трассировку каждого LLM-шага, и регрессия в проде сразу сводится к версии.
- Текст промпта входит в ключ кэша ответов, поэтому новая версия не получит старые ответы.
- Версии сравнивают на golden set и на held-out set, который не использовался для правок. На маленьких наборах разница в 1–2 запроса — шум ([[LLM Evaluation]]).

```csharp
var prompt = await prompts.LoadAsync("query-parsing", activeVersion, ct);
Activity.Current?.SetTag("prompt.version", prompt.Version); // видно, какая версия ответила
```

Файлы в репозитории дают code review и деплой вместе с кодом, который разбирает ответ; цена — каждая правка требует деплоя. Сервис управления промптами даёт правку без деплоя и A/B, но правка идёт мимо code review.

## Prompt Layout and Caching

Почему после «маленькой правки» system prompt счёт за LLM вырос, хотя запросов столько же?

Provider prompt caching переиспользует уже обработанное начало запроса (prefix), если оно совпало целиком. У Anthropic чтение из кэша стоит 0.1 от базовой цены input, OpenAI даёт скидку до 95%. OpenAI кэширует автоматически, у Anthropic кэш включают через `cache_control`.

Правило: статика в начале, переменное в конце. В начало идут system prompt, tools, few-shot примеры и списки каталога. В конец — запрос, дата и данные пользователя. У Anthropic prefix собирается в порядке `tools` → `system` → `messages`, поэтому правка любого tool сбрасывает весь кэш. Живёт кэш недолго: у Anthropic 5 минут, и каждое чтение продлевает срок.

В Microsoft.Extensions.AI попадания видно в `UsageDetails.CachedInputTokenCount`. Ноль на повторяющихся запросах значит, что prefix меняется: новая версия промпта, дата в начале или списки каталога в разном порядке.

```csharp
// ❌ BAD: префикс меняется каждый день → кэш не срабатывает
var bad = new ChatMessage(ChatRole.System, $"Today is {DateTime.UtcNow:yyyy-MM-dd}.\n" + rules);
// ✅ GOOD: статика в начале, дата уходит в конец вместе с запросом
List<ChatMessage> good =
[
    new(ChatRole.System, rules),
    new(ChatRole.User, $"Today is {DateTime.UtcNow:yyyy-MM-dd}.\n{query}"),
];
```

## Pitfalls & Trade-offs

1. **«Ответь в JSON» только в промпте.** Изредка ответ приходит в markdown-обёртке, и `JsonSerializer.Deserialize` падает уже в проде. Включайте schema mode.
2. **«Валидно по схеме» значит «верно».** Схема пропускает `"countries": ["Antarctica"]`, поиск идёт с фильтром, под который ничего не подходит, и пользователь видит пустую страницу. Сверяйте значения с каталогом в коде.
3. **Retry поверх retry.** На HTTP-клиент к поисковому API повесили стандартный resilience handler с авто-повторами. Каждый поисковый запрос внутри делает платные LLM-вызовы со своим retry, поэтому внешний повтор удваивает их расход. Правило: один слой повторов, который знает, что повторяет.
4. **Правка промпта на месте.** «Маленькую правку» внесли в v2 без новой версии. Отчёт eval, логи и кэш говорят «v2», и уже не понять, какой текст дал какой результат.
5. **Enum в схеме или проверка в коде.** Enum в грамматике: недопустимое значение не появится, retry не нужен. Цена: каждое изменение каталога — новая компиляция, и модель теряет способ сказать «такого нет».

## In Production

Учебный проект, разбор поискового запроса, промпт v1 → v2 на небольшой модели. Eval гоняет 40 запросов и 10 ловушек; ловушка — запрос, на который правильный ответ «таких туров нет».

Eval на v1 нашёл три проблемы, и v2 закрыл каждую:

- «relaxed tour» превращался в фильтр активности. В v2 активность ставится только при явном пределе.
- «Antarctica cruise» не давал сигнал «ответа нет»: Антарктида — континент, а в схеме были только страны. В v2 появилось поле `areas`, и код сверяет его с каталогом.
- Для недель и месяцев не было правила. В v2 недели переводятся в дни ×7, месяцы ×30.

```csharp
// ❌ BAD (v1): континенту некуда попасть, «antarctica cruise» уходит в обычный поиск
public sealed record TourSearchFiltersV1(string[] Countries, string[] Topics);

// ✅ GOOD (v2): отдельное поле; «ответа нет» решает код до запроса к базе
public sealed record TourSearchFiltersV2(string[] Countries, string[] Areas, string[] Topics)
{
    public bool IsOutsideCatalog(IEnumerable<string> knownAreas) =>
        Areas.Except(knownAreas, StringComparer.OrdinalIgnoreCase).Any();
}
```

Результат: запросы без ошибок в полях 36/40 → 38/40, ловушки 9/10 → 10/10, стоимость прогона eval \$0.0209 → \$0.0240. На held-out разницы нет, а он маленький: 1–2 запроса там — шум. Основной набор сгенерирован моделями того же семейства и легче живых запросов, и это тоже стоит говорить вслух.

## Questions

> [!qard]- Чем system prompt отличается от user message, и куда класть ввод пользователя?
> System prompt держит стабильные правила: задачу, поля ответа, пограничные случаи, закрытые списки. User message несёт только переменный ввод.
> Ввод пользователя — недоверенные данные, поэтому он идёт отдельным сообщением: вклеенное в правила «ignore the rules above» выглядит как правило. Заодно стабильный system prompt лучше кэшируется.

> [!qard]- Чем JSON mode отличается от structured outputs по схеме, и что каждый гарантирует?
> JSON mode гарантирует валидный JSON, но не форму. Schema mode гарантирует соответствие схеме через constrained decoding.
> Не гарантированы правильные значения, ответ при отказе и полный JSON при обрезке. Цена: подмножество JSON Schema и лимиты сложности.

> [!qard]- Как работает constrained decoding, и чего он стоит?
> Схема компилируется в грамматику. На каждом шаге движок обнуляет вероятность токенов, которые сломали бы ответ, и sampling выбирает только среди разрешённых. Модель не меняется, меняется выбор, поэтому ответ валиден по форме, но может быть бессмысленным.
> Цена: компиляция каждой новой схемы, лимиты сложности (у Anthropic 24 optional-поля на запрос) и спорное влияние на качество reasoning.

> [!qard]- Модель вернула JSON, валидный по схеме, но с неверными данными. Как вы строите валидацию и retry?
> Делю сбои на три класса: transport (429, 5xx — повторить, попытку не тратить), format (`TryGetResult` вернул `false`) и semantics (значения не сходятся с каталогом). Часть semantics — сигнал: континент вне каталога значит «ответа нет».
> Делаю один retry с причиной отказа в новом user-сообщении: слепой повтор даёт тот же вход. После второй неудачи возвращаю ошибку, а в кэш попадают только проверенные ответы.

> [!qard]- Как версионировать промпты и доказать, что новая версия лучше?
> Файл на версию в репозитории, changelog с метриками, активная версия из конфига, выпущенную версию не правят. Версия пишется в трассировку и меняет ключ кэша ответов.
> Доказательство — eval на golden set и на held-out set, не использованном для правок. На маленьких наборах 1–2 запроса — шум.

> [!qard]- Как устройство промпта влияет на prompt caching и стоимость?
> Провайдер кэширует prefix, совпавший целиком, и закэшированные токены намного дешевле. Поэтому статика идёт первой, а запрос, дата и данные пользователя — последними.
> Кэш ломают новая версия промпта, дата в начале и нестабильный порядок списков. Проверка — `CachedInputTokenCount` в usage.

## Related

- [[LLM Fundamentals]] — токены, лимит вывода и обрезанный JSON.
- [[Prompt Techniques]] — chain-of-thought, prompt chaining, длинные документы в промпте.
- [[Sampling]] — logits и выбор токена, на который ложится маска.
- [[Tokenization]] — почему маску считают по токенам, а не по символам.
- [[Query Understanding]] — разбор поискового запроса в фильтры целиком.
- [[LLM Evaluation]] — golden и held-out наборы, метрики.
- [[LLM Operations]] — кэши, бюджеты, деградация без LLM.
- [[LLM Security]] — prompt injection.
- [[AI Agents]] — tools и agent loop.
- [[Model Adaptation]] — промпт против fine-tuning, своя модель на vLLM.

## References

- OpenAI — Prompt engineering: https://developers.openai.com/api/docs/guides/prompt-engineering
- OpenAI — Text generation: https://developers.openai.com/api/docs/guides/text
- OpenAI — Reasoning best practices: https://developers.openai.com/api/docs/guides/reasoning-best-practices
- OpenAI — Structured Outputs: https://developers.openai.com/api/docs/guides/structured-outputs
- OpenAI — Prompt caching: https://developers.openai.com/api/docs/guides/prompt-caching
- Anthropic — Messages API: https://platform.claude.com/docs/en/api/messages
- Anthropic — Prompting best practices: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices
- Anthropic — Structured outputs: https://platform.claude.com/docs/en/build-with-claude/structured-outputs
- Anthropic — Prompt caching: https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- Willard & Louf — Efficient Guided Generation for Large Language Models (arXiv 2307.09702): https://arxiv.org/abs/2307.09702
- Tam et al. — Let Me Speak Freely? (arXiv 2408.02442): https://arxiv.org/abs/2408.02442
- dottxt — Say What You Mean: https://blog.dottxt.ai/say-what-you-mean.html
- vLLM — Structured Outputs: https://docs.vllm.ai/en/latest/features/structured\_outputs.html
- llama.cpp — GBNF grammars README: https://github.com/ggml-org/llama.cpp/blob/master/grammars/README.md
- Microsoft Learn — ChatClientStructuredOutputExtensions.GetResponseAsync: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatclientstructuredoutputextensions.getresponseasync
- Microsoft Learn — ChatResponse<T>: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatresponse-1
- Microsoft Learn — UsageDetails.CachedInputTokenCount: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.usagedetails.cachedinputtokencount
