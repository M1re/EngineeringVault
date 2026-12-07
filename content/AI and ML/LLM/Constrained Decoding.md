---
publish: true
title: Constrained Decoding
created: 2026-12-07
modified: 2026-12-07T14:47:15.413Z
published: 2026-12-07T14:47:15.413Z
tags:
  - llm
  - ai-engineering
  - structured-output
  - constrained-decoding
summary: "Как схема превращается в маску над токенами: грамматики и автоматы, движки Outlines, XGrammar и llguidance, strict-режимы провайдеров и цена — компиляция, лимиты сложности и качество ответа."
status: done
---

> [!summary]
> Режимы JSON / schema, их гарантии, валидация и retry — в hub [[Prompt Engineering and Structured Output]].
> Эта заметка — как схема превращается в маску над logits: грамматики и автоматы, движки (Outlines, XGrammar, llguidance), strict-режимы провайдеров и цена: компиляция, лимиты сложности и качество ответа.
> Валидный JSON ещё не значит хороший ответ: маска гарантирует форму, а смысл проверяете вы.

## Logit Masking

Модель просто предсказывает следующий токен. Как провайдер может _гарантировать_, что ответ пройдёт по схеме?

На каждом шаге модель выдаёт logits — оценку для каждого токена словаря, а sampling выбирает один токен. Эта цепочка разобрана в [[Sampling Parameters]].

`Constrained decoding` встраивается в эту цепочку снаружи модели. Код смотрит на состояние грамматики и запрещает токены, которые сделали бы ответ невалидным. Запрещённые токены получают нулевую вероятность: на logits накладывается маска до sampling. Модель не меняется, меняется только выбор.

Outlines-статья описывает это как переходы между состояниями конечного автомата (FSM). Один шаг по порядку:

1. Forward pass: модель считает logits для всего словаря.
2. Движок берёт состояние парсера и строит маску разрешённых токенов.
3. Запрещённые токены выпадают из выбора.
4. Sampling (temperature, top\_p) работает только с тем, что осталось.
5. Выбранный токен двигает состояние парсера.
6. Шаги повторяются, пока модель не выберет EOS — маска разрешает его только в завершённом состоянии грамматики.

Senior-деталь: токен — это не символ. Один токен может закрыть строку и открыть следующий ключ, например `",\n"`. Поэтому маску считают по токенам словаря, а не по символам грамматики ([[Tokenization]]). Наивно проверять надо весь словарь, например 128k токенов.

Пример из учебного проекта — AI-поиска по каталогу туров. Пусть у элементов `countries` в схеме стоит enum стран каталога. Тогда после `"countries": ["` разрешены только токены, которые продолжают одно из значений enum, и «Antarctica» физически не может появиться. В hub такую страну ловит код после ответа; цену запрета грамматикой разбирает Pitfalls & Trade-offs.

Маска не делает модель умнее. Если модель «хотела» токен вне грамматики, маска возьмёт лучший из разрешённых. Ответ будет валидным, но может оказаться бессмысленным.

```csharp
// Иллюстрация шага движка, не API библиотеки: IGrammarState придуман, −∞ — наш способ показать нулевую вероятность после softmax
static int PickNextToken(float[] logits, IGrammarState state, Func<float[], int> sample)
{
    for (var tokenId = 0; tokenId < logits.Length; tokenId++)
        if (!state.Allows(tokenId))
            logits[tokenId] = float.NegativeInfinity; // токен вне грамматики не может быть выбран ни при какой temperature
    return sample(logits); // дальше вызывающий код делает state = state.Advance(token)
}

public interface IGrammarState
{
    bool Allows(int tokenId);           // оставляет ли токен ответ валидным префиксом
    IGrammarState Advance(int tokenId); // новое состояние парсера после токена
}
```

## Grammars: Regex, FSM and CFG

Почему enum и плоский объект компилируются быстро, а рекурсивная схема или 30 optional-полей дают 400 «Schema is too complex for compilation»?

Два вида грамматик:

- Регулярное выражение эквивалентно `FSM` (finite-state machine). У автомата конечное число состояний и нет памяти о вложенности.
- `CFG` (context-free grammar) описывает вложенность и рекурсию. Ей нужен автомат со стеком (`pushdown automaton`): надо помнить, сколько скобок открыто.

Outlines-статья (Willard & Louf, 2023) направляет генерацию через regex и CFG. Её главная идея — заранее построить индекс по словарю: «состояние FSM → токены, которые FSM примет в этом состоянии». Тогда маска на шаге — lookup в hash map, и авторы заявляют O(1) в среднем на шаг.

Рекурсивная схема — дерево категорий, вложенные комментарии — не сводится к FSM, ей нужна CFG. Anthropic рекурсивные схемы не поддерживает и отвечает 400 с деталями; почему именно, документация не объясняет.

Почему дороги optional-поля. Anthropic компилирует JSON-схему в грамматику. Каждый необязательный параметр примерно удваивает часть пространства состояний грамматики: ключ может быть или не быть, и комбинации множатся.

Отсюда лимиты Anthropic на запрос (на 2026-12-07), общие для всех strict-схем в нём: 24 optional-параметра и 16 параметров с union-типами, то есть `anyOf` или массивом типов вроде `["string", "null"]`. Optional-поля, union-типы, вложенность и число tools усиливают друг друга. Поэтому 400 «Schema is too complex for compilation» возможен даже при соблюдении каждого явного лимита. Последний предохранитель — timeout компиляции 180 секунд.

Компиляция — разовая цена на схему. У OpenAI первый запрос с новой схемой идёт с дополнительной задержкой, пока API её обрабатывает. Anthropic кэширует скомпилированные грамматики на 24 часа с последнего использования. Следствие: схема, которая меняется на каждый запрос (enum собран из текущих данных), каждый раз платит компиляцию.

На self-hosted модели грамматика явная. В llama.cpp это GBNF: правила пишутся как `name ::= body`, `root` — стартовое правило, альтернативы разделяет `|`. Грамматика перечисляет ровно те строки, которые разрешены:

```text
root  ::= "{\"month\": " month "}"
month ::= "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "10" | "11" | "12"
```

## Engines: Outlines, XGrammar, llguidance

Вы поднимаете open-weight модель на vLLM. Как получить тот же strict JSON без облачного провайдера, и что выбрать как backend?

| Движок | Грамматики | Ключевая идея |
|---|---|---|
| Outlines (dottxt) | большая часть JSON Schema, regex, CFG | статья: индекс «состояние FSM → разрешённые токены» |
| XGrammar (arXiv 2411.15100) | CFG | context-independent токены проверяются заранее, context-dependent — во время генерации; persistent stack ускоряет вторые |
| llguidance (`guidance-ai`) | CFG | Earley-парсер поверх lexer, без заметной цены на старте; маска ~50 мкс одного ядра CPU для словаря 128k |
| llama.cpp | GBNF | подмножество JSON Schema конвертируется в GBNF; `llama-server` принимает поля `json_schema` и `grammar` |

llguidance в своём README заявляет, что питает OpenAI Structured Output (только JSON Schema) с 2025-05-20. Сама OpenAI этого не пишет.

Где .NET-инженер встречает эти движки (на 2026-12-07):

- vLLM: backends `xgrammar`, `guidance` и `outlines`, по умолчанию `auto` — сервер выбирает backend под запрос.
- vLLM принимает `response_format` с `"type": "json_schema"` или `structured_outputs` в `extra_body`. Старые поля `guided_*` (например, `guided_json`) удалены в v0.12.0.
- Ollama: нативный API берёт JSON-схему в поле `format`, OpenAI-совместимый — `response_format`.

Клиентский код тот же, что для облака: `IChatClient` и `ChatResponseFormat.ForJsonSchema<T>()`. Меняются только адрес и модель. Облако против своей модели — [[Model Adaptation and Self-Hosting]], эксплуатация vLLM — [[LLM Serving]].

Senior-деталь: движки поддерживают разные подмножества JSON Schema. Читайте документацию backend и прогоняйте eval на развёрнутом сервере, а не один запрос.

```csharp
using System.ClientModel;
using Microsoft.Extensions.AI;
using OpenAI;

// Сценарий, в проекте не запускался; servedModel — имя модели, под которым её поднял vLLM
IChatClient chat = new OpenAI.Chat.ChatClient(servedModel, new ApiKeyCredential("local"),
        new OpenAIClientOptions { Endpoint = new Uri("http://localhost:8000/v1") }) // меняется только адрес: грамматику применяет vLLM
    .AsIChatClient();
var options = new ChatOptions { ResponseFormat = ChatResponseFormat.ForJsonSchema<TourSearchFilters>() };
```

## Provider Strict Modes

Чем strict tool use отличается от structured output по схеме, и что из вашей схемы провайдер на самом деле enforce-ит?

1. **Два места, одна машина.** JSON outputs управляют тем, что модель говорит. Strict tool use проверяет, как модель вызывает функции. У Anthropic оба идут через один grammar pipeline.
2. **Механизм назван не везде.** Anthropic прямо пишет: constrained decoding по грамматике из схемы. OpenAI пишет только, что ответ ограничен схемой, и не говорит как.
3. **Что грамматика не выражает.** Числовые диапазоны и длину строк Anthropic не поддерживает (список — в hub); их, как и `min <= max` между полями, проверяет код.
4. **Регистр enum.** Anthropic не гарантирует регистр строковых `enum` и `const`; сравнивайте без учёта регистра.

Thinking и грамматика. У Anthropic грамматика JSON outputs действует только на прямой вывод модели, не на thinking и не на tool calls: аргументы tools ограничивает `strict` на самом tool. Состояние грамматики сбрасывается между секциями: модель рассуждает свободно, а структурирован только финальный ответ. В vLLM reasoning тоже совмещается со structured outputs; оговорки по отдельным моделям — в документации vLLM.

Strict через Microsoft.Extensions.AI. OpenAI-адаптер читает `strict` из `AdditionalProperties` под ключом `"strict"` (bool):

- для tools — сначала из `AdditionalProperties` функции, затем из `ChatOptions.AdditionalProperties`;
- для JSON-schema response format — из `ChatOptions.AdditionalProperties`.

Для Anthropic через M.E.AI всё зависит от адаптера, который вы используете: проверьте его код или документацию.

## Cost and Quality

Constrained decoding бесплатен? Почему после включения strict-схемы ответы стали валидными, но глупее?

Цена приходит в трёх местах, по порядку появления:

1. **Компиляция** каждой новой схемы: задержка первого запроса.
2. **Маска на каждом токене.** Это работа CPU, и движки здесь сильно различаются: llguidance заявляет ~50 мкс на маску, XGrammar — до 100x ускорения против других решений.
3. **Батчи на своей модели.** У каждой последовательности в батче своё состояние парсера и своя маска.

Качество — открытый спор, и решает ваш eval ([[LLM Evaluation]]), а не статьи. Маска не добавляет знаний, она убирает путь, который модель предпочла бы:

- Tam et al. 2024 («Let Me Speak Freely?») сообщают о значительном падении reasoning при ограничениях формата.
- dottxt (вендор Outlines, заинтересованная сторона) в ответе «Say What You Mean» пишет, что в статье были разные промпты для structured и unstructured прогонов, слабый промпт для JSON mode и one-shot пример, не похожий на вопросы. В их постановке structured generation выиграла.

Порядок полей — это порядок генерации. Если поле с ответом идёт первым, модель выбирает ответ до любого обоснования. Поле с коротким обоснованием перед ответом даёт модели место «подумать» внутри схемы. Reasoning-модели и так думают до вывода ([[LLM Fundamentals]]).

Не называйте это поле `reasoning`. У Anthropic свойство, которое просит мысли модели или пошаговые рассуждения, может вызвать отказ `reasoning_extraction`; документация советует просить короткое объяснение.

Порядок держится, только если оба поля обязательные: у Anthropic required-свойства идут первыми. Как .NET-экспортёр расставляет свойства в схеме, проверьте сами: залогируйте сгенерированную схему.

```csharp
// ❌ BAD: вердикт генерируется первым, обоснование потом подгоняется под него
public sealed record TourFitVerdict(bool Fits, string Justification);

// ✅ GOOD: сначала причина, потом вердикт: модель решает после того, как написала обоснование
public sealed record TourFitVerdict(string Justification, bool Fits);
```

## Pitfalls & Trade-offs

1. **«Strict значит правильно».** Грамматика гарантирует форму. Значение из enum может быть валидным и при этом не той страной, о которой просил пользователь. Смысловые проверки остаются в коде, как в hub.
2. **Схема пересобирается на каждый запрос.** Enum из живых данных даёт новый текст схемы. Каждый вызов платит задержку компиляции у OpenAI и промахивается мимо кэша грамматик у Anthropic.
3. **Enum в грамматике или проверка в коде.** Выигрыш: недопустимое значение не появится, retry не нужен. Цена: каждое изменение каталога — новая грамматика. Хуже того, ответ «такой страны нет» больше нельзя выразить: модель обязана выбрать существующую страну, даже неверную. А hub строит сигнал «ответа нет» именно на значении вне каталога.

## In Production

Типичная ошибка, не код проекта: учебный проект ходит к облачной модели через gateway и свою модель не поднимал.

Команда растит схему фильтров поиска до ~30 необязательных полей, по одному на фильтр в UI. Тестовая схема была маленькой, и тесты проходят. В проде на Anthropic structured outputs каждый запрос получает 400 «Schema is too complex for compilation». Поиск откатывается на обычный поиск без фильтров, релевантность падает, а тесты зелёные. Причина: 30 полей превышают лимит в 24 optional-параметра, а он считается по всем strict-схемам запроса вместе.

Первая мысль — сделать все поля required и nullable. Но `["integer", "null"]` — это union type со своим лимитом: 16 на запрос. Так лимит 24 optional меняется на лимит 16 union.

Рабочий фикс (первые пункты — по советам Anthropic):

- меньше полей в одном вызове, при необходимости два запроса вместо одного;
- плоская структура вместо вложенных объектов;
- required-поля, а «нет значения» — пустым массивом там, где поле и так массив, чтобы не тратить union-лимит;
- тест в CI, который один раз шлёт настоящую схему провайдеру.

BAD — каждое поле необязательно; в реальной схеме за этими тремя полями шли ещё 27:

```json
{
  "properties": {
    "countries": { "type": "array", "items": { "type": "string" } },
    "month": { "type": "integer" },
    "priceCap": { "type": "number" }
  },
  "required": []
}
```

GOOD — меньше полей, все обязательные, nullable только там, где пустого массива не бывает:

```json
{
  "properties": {
    "countries": { "type": "array", "items": { "type": "string" } },
    "month": { "type": ["integer", "null"] },
    "priceCap": { "type": ["number", "null"] }
  },
  "required": ["countries", "month", "priceCap"]
}
```

## Questions

> [!qard]- Как работает constrained decoding, и где в цепочке sampling стоит маска?
> На каждом шаге движок по состоянию парсера запрещает токены, которые сделали бы ответ невалидным: они получают нулевую вероятность, маска ложится на logits до sampling. Temperature и top\_p выбирают только среди разрешённых токенов, выбранный токен двигает парсер.
> Модель не меняется, меняется выбор. Поэтому ответ валиден по форме, но может быть бессмысленным: маска выбирает лучший из разрешённых, а не правильный.

> [!qard]- Почему регулярную схему можно свести к FSM, а рекурсивную — нет, и чем это грозит в проде?
> FSM не помнит вложенность, рекурсии нужен стек, то есть CFG и pushdown automaton. Для FSM Outlines заранее строит индекс «состояние → разрешённые токены», и маска становится lookup.
> В проде у Anthropic рекурсивная схема даёт 400. Optional-поля и union-типы раздувают грамматику: есть лимиты 24 и 16 на запрос и внутренний лимит размера, за которым 400 «Schema is too complex for compilation».

> [!qard]- Вы self-host-ите модель на vLLM или llama.cpp. Как получить гарантированный JSON, и какие есть движки?
> vLLM принимает `response_format` с `json_schema` и выбирает backend `xgrammar`, `guidance` или `outlines` (по умолчанию `auto`). llama.cpp конвертирует подмножество JSON Schema в GBNF или берёт грамматику напрямую. Клиент на .NET тот же `IChatClient`, меняется только endpoint.
> Нюанс: движки поддерживают разные подмножества JSON Schema, поэтому проверяю документацию backend и гоняю eval на развёрнутом сервере.

> [!qard]- Может ли constrained decoding ухудшить качество ответа, и что с этим делать?
> Может: маска убирает путь, который модель предпочла бы. Tam et al. 2024 сообщают о падении reasoning при ограничениях формата, dottxt отвечает, что дело в постановке эксперимента. Спор открыт.
> Что делаю: ставлю короткое обоснование перед полем ответа (не называю его `reasoning` — у Anthropic это может дать отказ), делаю поля обязательными, чтобы порядок сохранился, и сравниваю варианты на своём eval.

> [!qard]- Enum в схеме или проверка значения в коде — что выберете и почему?
> Enum в схеме гарантирует, что недопустимое значение не появится, и retry не нужен. Цена: схема следует за данными, каждое изменение каталога — новая компиляция и промах кэша грамматик. И модель теряет способ сказать «такого нет».
> Для маленького стабильного списка беру enum. Для каталога, который меняется, или когда «значение вне списка» — полезный сигнал, проверяю в коде и делаю один retry.

## Related

- [[Prompt Engineering and Structured Output]] — режимы JSON / schema, валидация и retry.
- [[Sampling Parameters]] — logits, softmax, temperature и top\_p.
- [[Tokenization]] — почему токены не совпадают с символами.
- [[How LLMs Work]] — цикл декодинга.
- [[LLM Fundamentals]] — reasoning-модели и что они делают до вывода.
- [[LLM Serving]] — vLLM в проде.
- [[Model Adaptation and Self-Hosting]] — облако против своей модели.
- [[Fine-Tuning]] — формат через дообучение вместо грамматики.
- [[AI Agents and Tool Calling]] — strict tools.
- [[LLM Evaluation]] — как мерить качество со схемой и без.
- [[LLM Quantization]] — сжатие весов для своей модели.
- [[Prompt Techniques]] — приёмы промптинга.

## References

- Willard & Louf — Efficient Guided Generation for Large Language Models (arXiv 2307.09702): https://arxiv.org/abs/2307.09702
- XGrammar (arXiv 2411.15100): https://arxiv.org/abs/2411.15100
- Tam et al. — Let Me Speak Freely? (arXiv 2408.02442): https://arxiv.org/abs/2408.02442
- dottxt — Say What You Mean: https://blog.dottxt.ai/say-what-you-mean.html
- Outlines docs: https://dottxt-ai.github.io/outlines/latest/
- guidance-ai/llguidance: https://github.com/guidance-ai/llguidance
- llama.cpp — GBNF grammars README: https://github.com/ggml-org/llama.cpp/blob/master/grammars/README.md
- vLLM — Structured Outputs: https://docs.vllm.ai/en/latest/features/structured\_outputs.html
- Ollama — Structured outputs: https://docs.ollama.com/capabilities/structured-outputs
- Anthropic — Structured outputs: https://platform.claude.com/docs/en/build-with-claude/structured-outputs
- OpenAI — Structured Outputs: https://developers.openai.com/api/docs/guides/structured-outputs
- OpenAI .NET README: https://github.com/openai/openai-dotnet
- Microsoft Learn — OpenAIClientExtensions.AsIChatClient: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.openaiclientextensions.asichatclient
- Microsoft Learn — ChatResponseFormat.ForJsonSchema: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatresponseformat.forjsonschema
- dotnet/extensions — OpenAIClientExtensions.cs: https://github.com/dotnet/extensions/blob/main/src/Libraries/Microsoft.Extensions.AI.OpenAI/OpenAIClientExtensions.cs
