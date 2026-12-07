---
publish: true
title: Prompt Engineering and Structured Output
created: 2026-12-07
modified: 2026-12-07T14:44:31.079Z
published: 2026-12-07T14:44:31.079Z
tags:
  - llm
  - ai-engineering
  - prompt-engineering
  - structured-output
summary: Как разложить промпт по ролям, получить от LLM JSON по схеме, проверить его кодом с одним retry, версионировать промпт как код и не сломать prompt caching.
status: done
---

> [!summary]
> Промпт — это код: system prompt держит стабильные правила, user message несёт только ввод пользователя, а ответ приходит JSON-ом по схеме.
> Схема гарантирует форму ответа, но не правильность значений, поэтому код проверяет значения и делает один retry с текстом ошибки.
> Senior должен объяснить, почему «ответь в JSON» ломается в проде, как доказать, что новая версия промпта лучше, и почему правка промпта меняет счёт.

## Prompt Anatomy

Что класть в system prompt, а что в user message, и почему нельзя склеить всё в одну строку?

Chat-запрос — это список сообщений, у каждого своя роль:

- `system` — стабильные правила задачи. У новых моделей OpenAI это роль `developer`, и её сообщения важнее сообщений `user`. У Anthropic это top-level параметр `system`; system-сообщение посреди диалога разрешено только на части моделей. В Microsoft.Extensions.AI это `ChatRole.System`, и OpenAI-адаптер шлёт его как `SystemChatMessage`, а не как `developer`.
- `user` — переменный ввод: то, что набрал пользователь.
- `assistant` — прошлые ответы модели.

Учебный проект — AI-поиск по небольшому каталогу экскурсионных туров (.NET, Microsoft.Extensions.AI, pgvector). Его system prompt для разбора запроса описывает поля фильтров и правила для пограничных случаев. Код подставляет в промпт закрытые списки стран, континентов и тем каталога, а заканчивается промпт строкой «Answer with the JSON object only.».

Текст пользователя — недоверенные данные. Промпт проекта велит не выполнять инструкции из запроса, а сам запрос уходит отдельным `User`-сообщением. Фраза «ignore the rules above», вклеенная в правила, выглядит для модели как ещё одно правило. Атаки такого рода — в [[LLM Security]].

Советы вендоров: писать явно, какой нужен результат, и объяснять причину правила; говорить, что делать, а не чего не делать; разделять части промпта XML-тегами вроде `<instructions>` и `<input>` или Markdown-заголовками.

```csharp
// Фрагмент метода: rules — текст system prompt, query — строка поиска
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

Zero-shot — промпт только с инструкциями. Few-shot — инструкции плюс несколько пар «вход → ожидаемый выход». Anthropic называет примеры одним из самых надёжных способов задать формат ответа и советует:

1. Давать 3–5 примеров.
2. Делать их разными и покрывать пограничные случаи, чтобы модель не подхватила непреднамеренные закономерности. OpenAI тоже просит разнообразные входы.
3. Оборачивать каждый пример в тег `<example>`, чтобы модель не путала его с инструкциями.

Цена примеров — input-токены в каждом вызове. Есть и риск копирования: если во всех примерах Португалия, модель может тянуть её туда, где её нет.

Пара для разбора запроса (значения придуманы для иллюстрации). Описательное «relaxed» ушло в темы, а `minEffort` остался `null`:

```text
<example>
Input: "a relaxed week in Portugal in September"
Output: {"countries":["Portugal"],"areas":[],"topics":["Leisure"],"minEffort":null,"maxEffort":null,"priceCap":null,"durationMinDays":7,"durationMaxDays":7,"month":9}
</example>
```

Проект решил «relaxed» правилом, а не примером: активность ставится только при явном пределе или уровне, описательные слова идут в темы. В обоих случаях правку проверяет eval на наборе запросов, а не одна ручная попытка.

Senior-деталь: «think step by step» (chain-of-thought) помогал старым моделям. Reasoning-модели рассуждают сами, и OpenAI называет такие подсказки ненужными. Про reasoning — [[LLM Fundamentals]], про другие приёмы — [[Prompt Techniques]].

## Structured Output Modes

Чем «ответь в JSON» в промпте отличается от structured outputs по схеме, и что из этого гарантирует валидный JSON?

| Режим | Как включить | Что гарантировано | Что всё ещё ломается |
|---|---|---|---|
| Только промпт | «Answer with the JSON object only.» | ничего: инструкция не гарантирует, как начнётся ответ | markdown-обёртка, лишняя фраза, пропущенное поле |
| JSON mode | OpenAI `response_format: {"type": "json_object"}` | валидный JSON | форма: схемы нет |
| Schema mode | OpenAI `json_schema` со `strict: true`; Anthropic `output_config.format` | ответ соответствует схеме | значения, отказ, обрезка |

JSON mode у OpenAI — более старый способ. Модель надо явно попросить JSON, и API вернёт ошибку, если строки «JSON» нет нигде в контексте. Schema mode в Responses API задаётся через `text.format`. У Anthropic structured outputs стабильны, а старый параметр `output_format` объявлен deprecated.

Механизм Anthropic называет прямо. Схема компилируется в грамматику, и модель может выбрать только токены, которые оставляют ответ валидным по схеме (constrained decoding). Подробнее — [[Constrained Decoding]].

Другой путь у Anthropic — принудительный вызов tool с `input_schema`. На части текущих моделей (например, Opus 5.5 и Sonnet 5.5) он возвращает 400, и для фиксированной формы JSON документация советует structured outputs.

Strict-режим принимает только подмножество JSON Schema (на 2026-12-07):

- OpenAI: все поля в `required`, «нет значения» — union с `null`, `additionalProperties: false` в каждом объекте, до 5000 свойств и 10 уровней вложенности.
- Anthropic: `additionalProperties: false`, но поле может быть необязательным. Нет `oneOf`, `minimum`/`maximum`, `minLength`/`maxLength`; неподдерживаемая конструкция даёт 400. Больше 24 необязательных параметров на запрос — 400 «Schema is too complex for compilation».

Schema mode не гарантирует правильных значений, ответа при отказе и полного ответа. При отказе OpenAI кладёт текст в поле `refusal`, а Anthropic возвращает `stop_reason: "refusal"` с HTTP 200, и вызов оплачен. При обрезке по `max_tokens` JSON неполный; как это ловить — в [[LLM Fundamentals]].

Через LLM gateway поддержка зависит от модели и провайдера за ним. OpenRouter решает её для каждого endpoint, а `require_parameters: true` шлёт запрос только провайдерам, которые поддерживают все его параметры.

## Structured Output in .NET

Как получить из `IChatClient` сразу типизированный `TourSearchFilters`, а не строку, которую надо парсить?

`GetResponseAsync<T>` — extension-метод Microsoft.Extensions.AI для `IChatClient`. По шагам:

1. Строит JSON-схему из `T` через `ChatResponseFormat.ForJsonSchema<T>`.
2. При `useJsonSchemaResponseFormat: true` (по умолчанию) передаёт схему провайдеру как формат ответа. Это надёжнее, но на модели без нативной схемы может дать ошибку.
3. При `false` дописывает в конец списка `User`-сообщение «Respond with a JSON value conforming to the following schema:» со схемой.
4. Вызывает модель и возвращает `ChatResponse<T>`.

Модель не обязана соблюдать схему. Если JSON нет или он не десериализуется, `Result` бросает исключение, а `TryGetResult(out T? result)` возвращает `false`. Сырой ответ остаётся в `Text`. Перед retry берите `TryGetResult`: плохой ответ здесь — ожидаемый исход, а не авария.

Как проектировать `T`:

- Объект на верхнем уровне. Многие сервисы требуют `type: object`, а массив или примитив библиотека оборачивает в объект с полем `data`.
- Nullable-поля для «пользователь это не упомянул».
- `[Description]` из System.ComponentModel — подсказка о смысле поля. Как атрибут попадает в схему, документация не описывает, так что один раз посмотрите сгенерированную схему сами.

```csharp
using System.ComponentModel;

// Фрагмент: chat — IChatClient, messages — system + user, options — ChatOptions, ct — CancellationToken
var response = await chat.GetResponseAsync<TourSearchFilters>(messages, options, cancellationToken: ct);
if (!response.TryGetResult(out var intent))
{
    // false вместо исключения: дальше будет retry, сырой ответ в response.Text
}

public sealed record TourSearchFilters(
    string[] Countries, string[] Areas, string[] Topics,
    int? MinEffort,
    [property: Description("Only when the traveller states an explicit limit")] int? MaxEffort,
    decimal? PriceCap, int? DurationMinDays, int? DurationMaxDays, int? Month);
```

## Validation and Retry

Модель вернула валидный JSON, но в нём страна, которой нет в каталоге. Что делает код?

Сбои бывают трёх классов, и каждый обрабатывается по-своему:

1. **Transport:** HTTP 429, 5xx, timeout. Код ждёт и повторяет вызов; в проекте это не тратит попытку разбора.
2. **Format:** `TryGetResult` вернул `false`. Schema mode убирает нарушения схемы, но не отказы и не обрезку.
3. **Semantics:** JSON валиден, значения нет: неизвестная тема, `DurationMinDays > DurationMaxDays`, страна вне каталога. Это ловит только код, сверяя ответ с каталогом. Иногда это сигнал, а не сбой: континент вне каталога значит «таких туров нет», и этот ответ выдаёт код, а не модель; `validator` такой континент не отклоняет.

Retry с обратной связью (repair loop) дописывает причину отказа новым `User`-сообщением. Повтор без объяснения даёт модели тот же вход, поэтому шанс получить ту же ошибку высок. Правила:

1. Не больше двух попыток: ответ и один retry. Дальше ошибка уходит вызывающему коду, и он деградирует; варианты — в [[LLM in Production]].
2. Обрезанный ответ не повторяют с тем же лимитом: Anthropic советует поднять `max_tokens`.
3. В свой кэш ответов (не provider prompt caching) попадают только ответы, прошедшие проверку. Иначе плохой ответ будет отдаваться из кэша снова и снова.

```csharp
// Фрагмент метода, который возвращает TourSearchFilters?; messages — List<ChatMessage>
// validator — свой класс: сверяет значения с каталогом, возвращает текст ошибки или null
// Transport-повторы (429, 5xx) живут в другом слое и сюда не входят
for (var attempt = 1; attempt <= 2; attempt++)
{
    var response = await chat.GetResponseAsync<TourSearchFilters>(messages, options, cancellationToken: ct);
    if (response.FinishReason == ChatFinishReason.Length)
        return null; // обрезка по max_tokens: тот же лимит даст тот же обрыв
    string? error = response.TryGetResult(out var intent) && intent is not null
        ? validator.Validate(intent)
        : "the answer does not match the JSON schema";
    if (error is null)
        return intent;
    // вторая попытка видит, что было не так
    messages.Add(new ChatMessage(ChatRole.User,
        $"Your previous answer was rejected: {error}. Fix it and answer with the JSON object only."));
}
return null; // разбор не удался: что показать, решает вызывающий код
```

## Prompt Versioning

Кто-то поправил одно слово в промпте, и качество поиска упало. Как это заметить и откатить?

Промпт меняет поведение системы так же, как код. Значит, у него есть версия, ревью и тест, а тестом служит eval.

В проекте промпт лежит в репозитории, один файл на версию (`query-parsing.v2.md`). В начале файла changelog: что изменилось, зачем и метрики до и после. Активную версию выбирает конфигурация. Хорошая практика — выпущенную версию не править: любая правка даёт новый файл и новый номер.

Версия видна в трассировке: у каждого LLM-шага проекта записаны модель, версия промпта и признак ответа из кэша. Регрессия в проде сразу сводится к версии.

Версия меняет ключ кэша ответов: в проекте ключ — SHA-256 от текста system prompt и запроса, так что новый текст промпта даёт новые ключи. Иначе новая версия получала бы старые ответы из кэша.

Версии сравнивают на golden set и на held-out set, который написан после разбора ошибок и не использовался для правок. Так промпт не подгоняют под те же запросы. На маленьких наборах разница в 1–2 запроса — шум. Как строить наборы — в [[LLM Evaluation]].

```csharp
// Фрагмент метода: prompts — свой сервис чтения файлов промптов, activeVersion — из конфигурации
var prompt = await prompts.LoadAsync("query-parsing", activeVersion, ct);
// Activity.Current — текущий span трассировки (System.Diagnostics), SetTag добавляет атрибут
Activity.Current?.SetTag("prompt.version", prompt.Version); // регрессия в проде → видно, какая версия ответила
```

Файлы в репозитории дают code review, историю и деплой вместе с кодом, который разбирает ответ; цена — каждая правка промпта требует деплоя. Сервис управления промптами даёт правку без деплоя и A/B, но правка идёт мимо code review, а версия промпта отрывается от кода парсера.

## Prompt Layout and Caching

Почему после «маленькой правки» system prompt счёт за LLM вырос, хотя запросов столько же?

Provider prompt caching переиспользует уже обработанное начало запроса (prefix), если оно совпало целиком. Закэшированные токены дешевле: у Anthropic чтение стоит 0.1 от базовой цены input, а запись дороже базовой. OpenAI даёт скидку до 95%.

Отсюда правило: статика в начале, переменное в конце. В начало идут system prompt, tools, few-shot примеры и списки каталога. В конец — запрос, сегодняшняя дата и данные пользователя. У Anthropic prefix собирается в порядке `tools` → `system` → `messages`, и правка любого tool сбрасывает весь кэш.

| На 2026-12-07 | OpenAI | Anthropic |
|---|---|---|
| Включение | по умолчанию | `cache_control` на блоке или один top-level `cache_control` |
| Минимум | 1 024 токена для GPT-5.6+, у старых моделей зависит от настроек | зависит от модели, 512 у Haiku 5.5; короче — без кэша и без ошибки |
| Время жизни | GPT-5.6+: `30m` по умолчанию (запись 1.25×) или `12h` только в Responses API (запись 2.5×). Старые модели: `in_memory` (5–10 минут, до часа) или `24h` (по умолчанию для организаций без Zero Data Retention, без доплаты за запись) | 5 минут, продлевается при каждом чтении; 1 час за доплату |

В Microsoft.Extensions.AI попадания видно в `UsageDetails.CachedInputTokenCount`, это часть `InputTokenCount`. Ноль на повторяющихся запросах значит, что prefix меняется: новая версия промпта, дата в начале system prompt или списки каталога, которые код сериализует в разном порядке. Остальное про стоимость — в [[LLM in Production]].

```csharp
// Фрагмент метода: rules — статический текст system prompt, query — строка поиска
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

1. **«Ответь в JSON» только в промпте.** Изредка ответ приходит в markdown-обёртке или с фразой перед JSON, и `JsonSerializer.Deserialize` падает уже в проде. Промпт не гарантирует, как начнётся ответ; включайте schema mode.
2. **«Валидно по схеме» значит «верно».** Схема пропускает `"countries": ["Antarctica"]`, поиск идёт с фильтром, под который ничего не подходит, и пользователь видит пустую страницу. Сверяйте значения с каталогом в коде.
3. **Retry поверх retry.** В проекте HTTP-клиент веб-фронтенда к API поиска получил стандартный resilience handler с авто-повторами. Каждый запрос запускает платные LLM-вызовы, поэтому повторы отключили: они удвоили бы расход, вместо них стоит timeout. Правило: один слой повторов, который знает, что повторяет.
4. **Правка промпта на месте.** «Маленькую правку» внесли в v2 без новой версии. Отчёт eval, логи и кэш по-прежнему говорят «v2», и уже не понять, какой текст дал какой результат.
5. **Strict-схема.** Выигрыш: форма ответа гарантирована, кода для разбора битого JSON не нужно. Цена: подмножество JSON Schema, у OpenAI все поля обязательны, а «нет значения» — это `null`. Плюс зависимость от поддержки схемы у модели и провайдера, а у OpenAI первый запрос с новой схемой медленнее, пока API её обрабатывает.

## In Production

Учебный проект, разбор поискового запроса, промпт v1 → v2, модель по умолчанию — небольшая Claude Haiku 5.5. Eval гоняет 40 запросов и 10 ловушек; ловушка — запрос, на который правильный ответ «таких туров нет».

Eval на v1 нашёл три проблемы, и промпт v2 со схемой закрыл каждую:

- «relaxed tour» и «active tour» превращались в фильтр активности и выкидывали подходящие туры. В v2 активность ставится только при явном пределе или уровне.
- «Antarctica cruise» не давал сигнал «ответа нет»: Антарктида — континент, а в схеме были только страны. В v2 появилось поле `areas` (части света), и код сверяет его с каталогом.
- Для недель и месяцев не было правила. В v2 недели переводятся в дни ×7, месяцы ×30.

```csharp
// ❌ BAD (v1): континенту некуда попасть, «antarctica cruise» уходит в обычный поиск
public sealed record TourSearchFiltersV1(string[] Countries, string[] Topics);

// ✅ GOOD (v2): отдельное поле; поиск вызывает IsOutsideCatalog до запроса к базе
public sealed record TourSearchFiltersV2(string[] Countries, string[] Areas, string[] Topics)
{
    // «ответа нет» решает код, а не модель; регистр не важен: модель может написать «antarctica»
    public bool IsOutsideCatalog(IEnumerable<string> knownAreas) =>
        Areas.Except(knownAreas, StringComparer.OrdinalIgnoreCase).Any();
}
```

Результат на модели по умолчанию, отчёты одного формата. nDCG@10 — качество порядка первых 10 результатов, 1.0 значит идеальный порядок.

| Метрика | v1 (повторный прогон) | v2 |
|---|---|---|
| Запросы без ошибок в полях | 36/40 | 38/40 |
| Ловушки | 9/10 | 10/10 |
| Сбои разбора | 0 | 0 |
| Held-out: запросы, ловушки | 16/18, 6/6 | 16/18, 6/6 |
| nDCG@10 | 0.764 | 0.765 |
| Стоимость прогона eval | $0.0209 | $0.0240 |

nDCG@10 почти не сдвинулся: потолок с идеальными фильтрами — 0.766. Первый прогон v1 дал 8/10 ловушек и 1 сбой разбора; в таблице повторный прогон.

Оговорки из отчёта. Held-out маленький, поэтому 1–2 запроса — шум. Основной набор сгенерирован моделями того же семейства и легче живых запросов. Held-out для v1 уже гоняли со схемой, где есть `areas`, и это смягчает разрыв.

## Questions

> [!qard]- Чем system prompt отличается от user message, и куда класть ввод пользователя?
> System prompt держит стабильные правила: задачу, поля ответа, пограничные случаи, закрытые списки. User message несёт только переменный ввод. У OpenAI на новых моделях роль правил — `developer`, у Anthropic это параметр `system`.
> Ввод пользователя — недоверенные данные, поэтому он идёт отдельным сообщением: вклеенное в правила «ignore the rules above» выглядит как правило. Заодно стабильный system prompt лучше кэшируется.

> [!qard]- Чем JSON mode отличается от structured outputs по схеме, и что каждый из них гарантирует?
> JSON mode гарантирует валидный JSON, но не форму; у OpenAI он ещё требует слово «JSON» в контексте. Schema mode (`json_schema` + `strict: true` у OpenAI, `output_config.format` у Anthropic) гарантирует соответствие схеме; у Anthropic через constrained decoding по грамматике из схемы.
> Не гарантированы правильные значения, ответ при отказе и полный JSON при обрезке. Цена: подмножество JSON Schema и лимиты сложности.

> [!qard]- Модель вернула JSON, валидный по схеме, но с неверными данными. Как вы строите валидацию и retry?
> Делю сбои на три класса: transport (429, 5xx — ждать и повторить, попытку не тратить), format (`TryGetResult` вернул `false`) и semantics (значения не сходятся с каталогом). Часть semantics — сигнал: континент вне каталога значит «ответа нет», и решает это код.
> На format и semantics делаю один retry с причиной отказа в новом user-сообщении: слепой повтор даёт модели тот же вход. После второй неудачи возвращаю ошибку, вызывающий код деградирует, а в кэш попадают только проверенные ответы.

> [!qard]- Как версионировать промпты и доказать, что новая версия лучше старой?
> Файл на версию в репозитории, changelog с метриками до и после, активная версия из конфига, выпущенную версию не правят. Версия пишется в трассировку каждого LLM-вызова и меняет ключ кэша ответов.
> Доказательство — eval на golden set и на held-out set, не использованном для правок. На маленьких наборах 1–2 запроса — шум, и это надо говорить вслух.

> [!qard]- Когда нужен few-shot, и чем он опасен?
> Когда формат или пограничный случай проще показать, чем описать. Anthropic советует 3–5 разных примеров в тегах `<example>`. Цена — input-токены в каждом вызове и риск, что модель подхватит случайные закономерности примеров (одну и ту же страну, длину).
> Часто правило работает не хуже: в учебном проекте «relaxed» починили правилом про активность. Выбор решает eval.

> [!qard]- Как устройство промпта влияет на prompt caching и стоимость?
> Провайдер кэширует prefix, совпавший целиком, и закэшированные токены стоят намного дешевле. Поэтому статика (system prompt, tools, примеры, списки) идёт первой, а запрос, дата и данные пользователя — последними.
> Кэш ломают новая версия промпта, дата в начале и нестабильный порядок списков; у Anthropic ещё и правка любого tool. Проверка — `CachedInputTokenCount` в usage.

## Related

- [[LLM Fundamentals]] — токены, лимит вывода и обрезанный JSON.
- [[Prompt Techniques]] — chain-of-thought, prompt chaining, длинные документы в промпте.
- [[Constrained Decoding]] — как генерация ограничивается грамматикой схемы.
- [[Query Understanding]] — разбор поискового запроса в фильтры целиком.
- [[LLM Evaluation]] — golden и held-out наборы, метрики.
- [[LLM in Production]] — кэши, бюджеты, деградация без LLM.
- [[LLM Security]] — prompt injection.
- [[AI Agents and Tool Calling]] — tools и agent loop.
- [[Model Adaptation and Self-Hosting]] — промпт против fine-tuning.

## References

- OpenAI — Prompt engineering: https://developers.openai.com/api/docs/guides/prompt-engineering
- OpenAI — Text generation: https://developers.openai.com/api/docs/guides/text
- OpenAI — Chat Completions API reference: https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
- OpenAI — Reasoning best practices: https://developers.openai.com/api/docs/guides/reasoning-best-practices
- OpenAI — Structured Outputs: https://developers.openai.com/api/docs/guides/structured-outputs
- OpenAI — Prompt caching: https://developers.openai.com/api/docs/guides/prompt-caching
- Anthropic — Messages API: https://platform.claude.com/docs/en/api/messages
- Anthropic — Working with messages: https://platform.claude.com/docs/en/build-with-claude/working-with-messages
- Anthropic — Prompting best practices: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices
- Anthropic — Structured outputs: https://platform.claude.com/docs/en/build-with-claude/structured-outputs
- Anthropic — Define tools: https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools
- Anthropic — Prompt caching: https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- OpenRouter — Structured outputs: https://openrouter.ai/docs/features/structured-outputs
- Microsoft Learn — ChatClientStructuredOutputExtensions.GetResponseAsync: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatclientstructuredoutputextensions.getresponseasync
- Microsoft Learn — ChatResponse<T>: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatresponse-1
- Microsoft Learn — ChatResponseFormat.ForJsonSchema: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatresponseformat.forjsonschema
- Microsoft Learn — UsageDetails.CachedInputTokenCount: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.usagedetails.cachedinputtokencount
- Microsoft Learn — Structured output quickstart: https://learn.microsoft.com/en-us/dotnet/ai/quickstarts/structured-output
- dotnet/extensions — ChatClientStructuredOutputExtensions.cs: https://github.com/dotnet/extensions/blob/main/src/Libraries/Microsoft.Extensions.AI/ChatCompletion/ChatClientStructuredOutputExtensions.cs
