---
publish: true
title: Prompt Techniques
created: 2026-12-07
modified: 2026-12-07T14:44:31.156Z
published: 2026-12-07T14:44:31.156Z
tags:
  - llm
  - ai-engineering
  - prompt-engineering
  - chain-of-thought
summary: "Приёмы, которые меняют то, как модель рассуждает: chain-of-thought, self-consistency, prompt chaining, роль в system prompt и размещение длинных документов, плюс где каждый из них перестаёт работать и сколько стоит."
status: done
---

> [!summary]
> Роли сообщений, few-shot, schema mode, retry, версии промпта и раскладка под кэш — в [[Prompt Engineering and Structured Output]]. Эта заметка добавляет приёмы, которые меняют то, _как_ модель рассуждает: chain-of-thought, self-consistency, prompt chaining, роль и длинные документы.
> Каждый приём простой. Senior должен знать, когда приём уже не нужен (reasoning-модели), где он ломается (поле `reasoning` в JSON) и сколько он стоит (N вызовов вместо одного).

## Chain-of-Thought

Модель ошибается в задаче из нескольких шагов. Поможет ли «think step by step», и на какой модели это только увеличит счёт?

Chain-of-thought (CoT) — модель пишет промежуточные шаги до ответа. Есть два классических варианта:

- **Few-shot CoT** (Wei et al., 2022): в промпт кладут несколько примеров, где показан не только ответ, но и рассуждение. Авторы пишут, что такая способность появляется у достаточно больших моделей.
- **Zero-shot CoT** (Kojima et al., 2022): примеров нет, перед ответом добавляют одну фразу «Let's think step by step».

Почему это работает. Модель генерирует токены слева направо, и каждый следующий токен считается с учётом уже написанных. Ответ, который идёт после шагов, опирается на эти шаги. Рассуждение, написанное _после_ ответа, на ответ уже не влияет: ответ сгенерирован раньше. Как устроена генерация — в [[How LLMs Work]].

Цена — output-токены и latency в каждом вызове. Гайд по GPT-4.1 (это не reasoning-модель) прямо называет CoT компромиссом: выше стоимость и задержка из-за лишних output-токенов.

Senior-деталь: reasoning-модели рассуждают сами. OpenAI советует не писать им CoT-подсказки: «think step by step» и «explain your reasoning» не нужны. У Anthropic глубину рассуждения задают adaptive thinking и `effort`. Старый ручной бюджет `budget_tokens` объявлен deprecated, и Claude 4.7+ отвечает на него 400. Подробнее про reasoning и effort — [[LLM Fundamentals]].

Если thinking включён, Anthropic советует общую инструкцию вместо расписанного плана: «think thoroughly» часто даёт рассуждение лучше, чем шаги, придуманные человеком. Few-shot CoT при этом жив: разобранные примеры влияют на то, как Claude подходит к похожим задачам в своих thinking-блоках. Но на текущих моделях Claude примеры с рассуждением в тегах вроде `<thinking>` могут вызвать отказ `reasoning_extraction`.

### CoT inside structured output

Ключи JSON модель тоже пишет слева направо. OpenAI Structured Outputs выдаёт ключи в порядке схемы, которую получила модель. Anthropic сохраняет порядок схемы, но required-поля идут первыми, optional — после; внутри каждой группы порядок схемы сохраняется. Если порядок важен, Anthropic советует сделать все поля required.

Отсюда наш вывод из механизма генерации, а не совет вендора: поле с обоснованием, которое должно влиять на оценку, ставят _до_ оценки. Поле после оценки только тратит токены.

В .NET порядок полей в схеме задаёт тип. В примере `JsonSchemaExporter` для `record Person(string Name, int Age, string? Address = null)` свойства идут в порядке параметров record. Что Microsoft.Extensions.AI строит схему в том же порядке, документация не говорит — один раз посмотрите сгенерированную схему.

```csharp
// Только для моделей, которые принимают обоснование в JSON (на текущих Claude — см. In Production)
// сначала обоснование, потом оценка: модель пишет слева направо
public sealed record TourRelevance(string Rationale, int RelevanceScore);
```

Видимое рассуждение не обязательно отражает, как модель на самом деле пришла к ответу. Исследование Anthropic «Reasoning Models Don't Always Say What They Think» (2025) показывает: мониторинг CoT полезен ровно настолько, насколько CoT верно передаёт настоящий ход рассуждения, и не может исключить нежелательное поведение. Поэтому текст рассуждения не показывают пользователю как «объяснение решения».

## Self-Consistency

Один и тот же запрос классификатор размечает то «Culture», то «Adventure». Как получить устойчивый ответ, и сколько это стоит?

Self-consistency (Wang et al., 2022) — на один вход генерируют N независимых CoT-ответов и берут самый частый финальный ответ, то есть majority vote. Интуиция: к верному ответу ведут разные пути рассуждения, и они сходятся к одному значению. Ошибочные пути чаще расходятся по разным значениям, поэтому редко набирают большинство.

Приёму нужны два условия.

1. **Дискретный ответ.** Голосуют по метке, числу или значению enum. Для свободного текста извлечь сравнимый ответ нельзя, и обычный self-consistency к нему не применим. Вариант для свободного текста — Universal Self-Consistency (Chen et al., 2023): самый согласованный ответ среди кандидатов выбирает сама LLM.
2. **Разные ответы.** Метод сэмплирует разнообразные пути рассуждения вместо одного greedy-пути. Пять одинаковых ответов — это пять оплаченных копий одного голоса.

Разнообразие обычно задаёт sampling: выше `temperature` — случайнее ответ, ниже — сфокусированнее. Но этот рычаг есть не везде. На Claude 4.7+ `temperature`, `top_p` и `top_k` не поддерживаются, и значение не по умолчанию даёт 400; с API version `2026-10-21` так на любой модели Claude, и 400 даёт любое значение. У OpenAI при reasoning effort не `none` `temperature` нужно убрать. Насколько различаются N ответов без этого параметра, документация не обещает: измерьте долю различий на своём eval.

Цена — N× input и output. Если вызовы идут параллельно, latency равна самому медленному из N. Input частично спасает prompt caching: N вызовов с одинаковым prefix переиспользуют кэш, у OpenAI закэшированный input дешевле до 95% (на 2026-12). Раскладка промпта под кэш — в хабе.

Бонус: доля голосов — грубая оценка уверенности. Три голоса из пяти за «Culture» — слабый сигнал, как и ничья 2–2–1: `MaxBy` молча берёт первую группу. Такой ответ можно отдать в fallback или человеку.

```csharp
// Фрагмент метода: chat — IChatClient, messages и options — общие для всех N вызовов
var answers = await Task.WhenAll(Enumerable.Range(0, 5).Select(_ =>
    chat.GetResponseAsync<ThemeLabel>(messages, options, cancellationToken: ct)));

var winner = answers
    .Select(r => r.TryGetResult(out var label) ? label?.Theme : null)
    .OfType<string>()          // неразобранные ответы не голосуют
    .GroupBy(theme => theme)
    .MaxBy(g => g.Count());    // большинство голосов; доля голосов — грубая уверенность
double voteShare = winner is null ? 0 : (double)winner.Count() / answers.Length;

public sealed record ThemeLabel(string Theme);
```

## Prompt Chaining

Один промпт разбирает запрос, ищет туры, оценивает их и пишет ответ, и всё делает средне. Разбить на несколько вызовов?

Prompt chaining — задача делится на шаги, выход одного вызова становится входом следующего, а между шагами работает код (gate). Gate проверяет промежуточный результат и решает, нужен ли следующий шаг.

Anthropic формулирует это осторожно. С adaptive thinking и оркестрацией subagent'ов Claude проводит большую часть многошагового рассуждения сам. Явная цепочка всё ещё полезна, когда нужно видеть промежуточные результаты или навязать конкретную структуру pipeline. Самый частый пример у Anthropic — self-correction: черновик → проверка по критериям → доработка. Каждый шаг — отдельный API-вызов, поэтому на любом шаге можно логировать, оценивать и ветвиться.

Что даёт цепочка:

- у каждого шага свой промпт, своя схема и свой eval;
- на простой шаг можно поставить модель дешевле;
- ошибка локализуется в шаге, а промежуточный результат виден в трассировке.

Чем платят: latency складывается, вызовов больше, а ошибка первого шага течёт дальше, если gate её не поймал.

Учебный проект устроен именно так. LLM разбирает запрос в фильтры, затем идёт поиск, а после поиска отдельный LLM-шаг переранжирует кандидатов. Проверку фильтров кодом и retry описывает хаб. Здесь важно другое: пустой результат поиска стоит превращать в ответ «таких туров нет» прямо в коде, без следующего LLM-вызова.

```csharp
// Фрагмент метода, который возвращает SearchOutcome; filterExtractor, tourCatalog, fitJudge — свои сервисы
TourSearchFilters? filters = await filterExtractor.ExtractFiltersAsync(query, ct); // шаг 1: LLM
if (filters is null)
    return SearchOutcome.CannotParse(); // gate: разбор не удался, дальше идти не с чем

IReadOnlyList<TourDocument> candidates = await tourCatalog.LookupAsync(filters, ct); // поиск, не LLM
if (candidates.Count == 0)
    return SearchOutcome.NoTours(); // gate: следующий LLM-вызов не нужен, ответ решает код

var ordered = await fitJudge.OrderByFitAsync(query, candidates, ct); // шаг 2: LLM
return SearchOutcome.ToursByFit(ordered);
```

Граница темы. Routing, parallelization, orchestrator-workers и evaluator-optimizer — в [[Agent Workflow Patterns]]. Чем фиксированная цепочка отличается от agent loop, где шаги выбирает модель, — в [[AI Agents and Tool Calling]].

## Role Prompting

«You are a senior travel consultant with 20 years of experience» — это реально что-то меняет?

Role prompting — роль модели в system prompt. Anthropic пишет, что роль фокусирует поведение и тон Claude под вашу задачу и что помогает даже одно предложение. В примере Anthropic роль задана через top-level параметр `system`.

```text
You are a travel consultant who answers questions about the tours in our catalog.
```

Что роль даёт надёжно: тон, стиль, фокус на домене и уровень ответа под аудиторию.

Чего роль не даёт: знаний. Модель не узнает расписание туров оттого, что её назвали консультантом. Исследование «When 'A Helpful Assistant' Is Not Really Helpful» (Zheng et al., arXiv 2311.10054) проверило 4 семейства моделей на 2 410 фактических вопросах. Персоны в system prompt не улучшили качество, а эффект отдельной персоны во многом случаен. В отдельных условиях прирост бывает, но рассчитывать на него нельзя.

Вместо длинной легенды дайте контекст: кто пользователь, что за продукт и зачем правило. Anthropic пишет, что объяснение причины инструкции помогает Claude дать более точный ответ. Про явные правила и их причины — в хабе.

## Long-Context Placement

В промпт уходят описания 20 туров по 1 000 токенов. Куда ставить документы, а куда вопрос?

Премисса: модели хуже находят нужный факт в середине длинного контекста. Подробно, вместе с context rot, — в [[LLM Fundamentals]]. Здесь — как раскладывать сам промпт.

Совет Anthropic для входов от 20k токенов: длинные документы — в начало промпта, выше вопроса, инструкций и примеров. Вопрос в конце улучшал качество ответа до 30% в их тестах, особенно на сложных входах из нескольких документов. Это верхняя граница на их тестах, а не обещание для вашей задачи.

Каждый документ оборачивают в теги. Anthropic предлагает `<document>` с подтегами `<document_content>` и `<source>` (и другими метаданными). Документы вкладывают в `<documents>`, каждый как `<document index="n">`. В `<source>` кладите стабильный id тура: тогда ответ сможет сослаться на источник, а код — проверить эту ссылку.

Для вопросов по длинным документам Anthropic предлагает сначала выписать релевантные цитаты в теги `<quotes>`, а потом отвечать на их основе. Модель сначала находит факты, а потом рассуждает о них.

У OpenAI совет другой, и он из гайда по GPT-4.1: в идеале ставить инструкции и в начале, и в конце контекста; если один раз, то выше контекста лучше, чем ниже. Советы двух вендоров не совпадают, поэтому раскладку для своей модели выбирает eval.

Раскладка связана с кэшем. OpenAI советует ставить переиспользуемые примеры и справочный материал перед меняющимся вводом пользователя: тогда общий prefix остаётся пригодным для prompt caching. Кэш срабатывает, только если совпал весь prefix. Документы из retrieval меняются на каждом запросе, поэтому им кэш не помогает. Как упорядочить найденные куски — в [[RAG and Grounding]].

```csharp
// Фрагмент метода (using System.Text): tours — IReadOnlyList<TourDocument>, question — вопрос пользователя
var prompt = new StringBuilder("<documents>\n");
for (var i = 0; i < tours.Count; i++)
{
    prompt.Append($"<document index=\"{i + 1}\"><source>{tours[i].TourCode}</source>")
          .Append($"<document_content>{tours[i].Blurb}</document_content></document>\n");
}
prompt.Append("</documents>\n");
prompt.Append(question); // вопрос в конце, после всех документов

public sealed record TourDocument(string TourCode, string Blurb);
```

## Pitfalls & Trade-offs

1. **CoT поверх reasoning-модели.** В промпт к reasoning-модели дописали «think step by step». Модель и так рассуждает внутри, OpenAI называет такую подсказку ненужной. Глубину задают через effort, а не фразой в промпте.
2. **Обоснование после ответа.** Схема `{ "score", "reasoning" }`: оценка уже сгенерирована, когда модель начинает обоснование. На Anthropic optional-поле уезжает в конец, даже если в схеме оно стоит первым. Итог — лишние токены без влияния на ответ.
3. **Self-consistency.** Выигрыш: устойчивый ответ там, где ответ дискретный, и оценка уверенности по доле голосов. Цена: N× токенов и latency самого медленного вызова. Если ответы не различаются, все N вызовов дают один голос, а платите за N.
4. **Prompt chaining.** Выигрыш: каждый шаг можно отдельно проверить eval, поменять и поставить на него модель дешевле. Цена: latency складывается, а ошибка шага без gate проходит дальше. Пример: разбор потерял фильтр страны, поиск вернул туры из других стран, и rerank старательно упорядочил не те туры.
5. **Вопрос посреди документов.** Промпт собран как «инструкции → вопрос → 20 описаний туров без разметки». Вопрос оказался выше документов, а у документов нет id. Модель хуже находит нужный факт и не может сослаться на тур, а код не может проверить ссылку.

## In Production

Типичная ошибка, не код проекта. LLM-rerank туров возвращает JSON по схеме: оценку релевантности и поле `reasoning`. Команда добавила `reasoning`, «чтобы модель думала».

Симптом первый: output-токены выросли, а качество на eval не изменилось. Оценка генерируется раньше обоснования, поэтому обоснование на неё не влияет.

Симптом второй, на текущих моделях Claude: поле `reasoning`, `thinking` или `trace` в JSON может вызвать отказ `reasoning_extraction`. Отказ приходит с HTTP 200 и `stop_reason: "refusal"`, ответ может не соответствовать схеме, а сгенерированные токены оплачены. В .NET это может выглядеть как `TryGetResult`, вернувший `false`, на части запросов.

```csharp
// ❌ BAD: оценка написана до обоснования; на текущих Claude поле Reasoning может вызвать refusal
public sealed record TourRelevanceV1(int RelevanceScore, string Reasoning);

// ✅ GOOD (текущие Claude): рассуждает adaptive thinking, в JSON — цитаты из описания тура, и они идут до оценки
public sealed record TourRelevanceV2(string[] CatalogQuotes, int RelevanceScore);
```

Исправление зависит от модели.

1. **Текущие Claude.** Поле рассуждения убрать, глубину рассуждения задать adaptive thinking и `effort`. Если нужно объяснение, Anthropic советует просить короткое объяснение или доказательства результата. Здесь это цитаты из описания тура. Само рассуждение можно читать из summarized thinking-блоков (`display: "summarized"`).
2. **Модели, которые принимают обоснование в JSON.** Поле обоснования поставить первым и сделать required. Ключи идут в порядке схемы, а что раннее поле улучшает оценку — наш вывод из механизма генерации, не совет вендора. Порядок полей в схеме из `record` проверьте по сгенерированной схеме.

Цитаты перед оценкой — тот же приём, что quote extraction для длинных документов. Что новая схема лучше, доказывает eval до и после на одном наборе ([[LLM Evaluation]]), а не одна ручная попытка.

## Questions

> [!qard]- Что такое chain-of-thought, почему он помогает, и когда его не нужно просить?
> CoT — модель пишет промежуточные шаги до ответа: через примеры с рассуждением (few-shot CoT) или фразой «Let's think step by step» (zero-shot CoT).
> Помогает, потому что модель генерирует слева направо, и ответ опирается на уже написанные шаги. Цена — output-токены и latency в каждом вызове.
> Reasoning-моделям CoT-подсказки не нужны: они рассуждают сами, а глубину задают effort и adaptive thinking. На текущих Claude примеры с рассуждением в `<thinking>` могут вызвать отказ.

> [!qard]- Как работает self-consistency, и для каких задач он не подходит?
> N независимых CoT-ответов на один вход, итог — самый частый финальный ответ. Верные пути сходятся к одному значению, ошибки обычно расходятся. Доля голосов заодно даёт грубую уверенность.
> Не подходит для свободного текста: голосовать не по чему, для этого есть Universal Self-Consistency, где выбирает сама LLM. Бесполезен без разнообразия ответов, а на Claude 4.7+ `temperature` не задать.
> Цена — N× токенов и latency самого медленного вызова; input частично окупает prompt caching.

> [!qard]- В structured output есть поля `reasoning` и `answer`. Важен ли их порядок, и почему?
> Важен: модель пишет ключи в порядке схемы, и поле после ответа на ответ уже не влияет. У Anthropic required-поля идут первыми, поэтому optional `reasoning` уедет в конец.
> Senior добавит: на текущих Claude поле `reasoning` в JSON может дать отказ `reasoning_extraction` с HTTP 200 и оплаченными токенами. Там рассуждение отдают adaptive thinking, а в JSON просят короткое объяснение или цитаты.
> На моделях, которые такое поле принимают, его ставят первым и required, а эффект проверяют eval.

> [!qard]- Когда разбивать задачу на цепочку промптов, а когда оставить один вызов?
> Цепочка нужна, когда шаги разные по природе (разбор, поиск, ранжирование), когда нужно видеть и проверять промежуточный результат или когда код между шагами решает, идти ли дальше. Пустой поиск — ответ «таких туров нет» без следующего LLM-вызова.
> Цена — сумма latency, больше вызовов и ошибка первого шага, которая течёт дальше без gate.
> Один вызов оставляют, когда модель с adaptive thinking справляется сама: Anthropic прямо говорит, что большую часть многошагового рассуждения Claude проводит сам.

> [!qard]- Где в промпте размещать длинные документы и вопрос, и почему?
> По Anthropic: документы в начало, в `<documents>` с `index`, `<source>` и `<document_content>`, вопрос и инструкции в конец. Вопрос в конце давал до 30% в их тестах, особенно на нескольких документах. Можно попросить сначала выписать цитаты в `<quotes>`.
> Причина — модели хуже используют середину длинного контекста. Гайд по GPT-4.1 советует инструкции и до, и после контекста, так что для своей модели раскладку проверяет eval.
> Общие для всех запросов документы в начале ещё и кэшируются; документы из retrieval кэш не спасёт.

## Related

- [[Prompt Engineering and Structured Output]] — хаб: роли, few-shot, schema mode, retry, кэш.
- [[LLM Fundamentals]] — reasoning effort, adaptive thinking, lost in the middle.
- [[How LLMs Work]] — почему генерация идёт слева направо.
- [[Agent Workflow Patterns]] — routing, parallelization, orchestrator-workers, evaluator-optimizer.
- [[AI Agents and Tool Calling]] — цепочка против agent loop.
- [[RAG and Grounding]] — порядок найденных кусков и ссылки на источники.
- [[LLM Evaluation]] — как доказать, что приём помог.
- [[Sampling Parameters]] — temperature и разнообразие ответов.

## References

- Wei et al., 2022 — Chain-of-Thought Prompting Elicits Reasoning in Large Language Models: https://arxiv.org/abs/2201.11903
- Kojima et al., 2022 — Large Language Models are Zero-Shot Reasoners: https://arxiv.org/abs/2205.11916
- Wang et al., 2022 — Self-Consistency Improves Chain of Thought Reasoning in Language Models: https://arxiv.org/abs/2203.11171
- Chen et al., 2023 — Universal Self-Consistency: https://arxiv.org/abs/2311.17311
- Chen et al., 2025 — Reasoning Models Don't Always Say What They Think: https://arxiv.org/abs/2505.05410
- Anthropic — Reasoning models don't always say what they think: https://www.anthropic.com/research/reasoning-models-dont-say-think
- Zheng et al. — When "A Helpful Assistant" Is Not Really Helpful: Personas in System Prompts Do Not Improve Performances of Large Language Models: https://arxiv.org/abs/2311.10054
- Liu et al., 2023 — Lost in the Middle: https://arxiv.org/abs/2307.03172
- Anthropic — Prompting best practices: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices
- Anthropic — Extended thinking: https://platform.claude.com/docs/en/build-with-claude/extended-thinking
- Anthropic — Structured outputs: https://platform.claude.com/docs/en/build-with-claude/structured-outputs
- Anthropic — Refusals and fallback: https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback
- Anthropic — Working with messages: https://platform.claude.com/docs/en/build-with-claude/working-with-messages
- OpenAI — Reasoning best practices: https://developers.openai.com/api/docs/guides/reasoning-best-practices
- OpenAI — GPT-4.1 prompting guide: https://developers.openai.com/cookbook/examples/gpt4-1\_prompting\_guide
- OpenAI — Structured Outputs: https://developers.openai.com/api/docs/guides/structured-outputs
- OpenAI — Prompt engineering: https://developers.openai.com/api/docs/guides/prompt-engineering
- OpenAI — Prompt caching: https://developers.openai.com/api/docs/guides/prompt-caching
- OpenAI — Deployment checklist: https://developers.openai.com/api/docs/guides/deployment-checklist
- OpenAI — Chat Completions API reference: https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
- Microsoft Learn — Customize property names and order (System.Text.Json): https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/customize-properties
- Microsoft Learn — JSON schema exporter: https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/extract-schema
