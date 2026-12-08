---
publish: true
title: Prompt Techniques
created: 2026-12-07
modified: 2026-12-08T14:13:58.357Z
published: 2026-12-08T14:13:58.357Z
tags:
  - llm
  - ai-engineering
  - prompt-engineering
  - chain-of-thought
summary: "Приёмы, которые меняют то, как модель рассуждает: chain-of-thought, self-consistency, prompt chaining, роль в system prompt и размещение длинных документов, плюс где каждый из них перестаёт работать и сколько стоит."
status: done
order: 6
prereqs:
  - "[[Prompt Engineering]]"
---

> [!summary]
> Роли сообщений, few-shot, schema mode и retry — в [[Prompt Engineering]]. Эта заметка — приёмы, которые меняют то, _как_ модель рассуждает: chain-of-thought, self-consistency, prompt chaining, роль и длинные документы.
> Каждый приём простой. Важно знать, когда он уже не нужен (reasoning-модели), где ломается (поле `reasoning` в JSON) и сколько стоит (N вызовов вместо одного).

## Chain-of-Thought

Модель ошибается в задаче из нескольких шагов. Поможет ли «think step by step»?

Chain-of-thought (CoT) — модель пишет промежуточные шаги до ответа. Два классических варианта:

- **Few-shot CoT** (Wei et al., 2022): в промпт кладут примеры, где показан не только ответ, но и рассуждение.
- **Zero-shot CoT** (Kojima et al., 2022): примеров нет, перед ответом добавляют фразу «Let's think step by step».

Почему это работает. Модель генерирует токены слева направо, и каждый следующий токен опирается на уже написанные. Ответ после шагов опирается на эти шаги. Рассуждение _после_ ответа на ответ уже не влияет ([[LLM Internals]]).

Цена — output-токены и latency в каждом вызове.

Reasoning-модели рассуждают сами. OpenAI советует не писать им CoT-подсказки. У Anthropic глубину рассуждения задают adaptive thinking и `effort` ([[LLM Fundamentals]]). Если thinking включён, общая инструкция «think thoroughly» часто работает лучше плана, расписанного человеком.

### CoT inside structured output

Ключи JSON модель тоже пишет слева направо, в порядке схемы. У Anthropic есть оговорка: required-поля идут первыми, optional — после. Если порядок важен, делайте все поля required.

Поле с обоснованием, которое должно влиять на оценку, ставят _до_ оценки. Поле после оценки только тратит токены. В .NET порядок полей задаёт тип, но один раз посмотрите сгенерированную схему.

```csharp
// сначала обоснование, потом оценка: модель пишет слева направо
public sealed record TourRelevance(string Rationale, int RelevanceScore);
```

На текущих Claude — см. In Production: короткое объяснение или цитаты, а не рассуждение.

Видимое рассуждение не обязательно отражает, как модель на самом деле пришла к ответу (Anthropic, «Reasoning Models Don't Always Say What They Think», 2025). Поэтому текст рассуждения не показывают пользователю как «объяснение решения».

## Self-Consistency

Один и тот же запрос классификатор размечает то «Culture», то «Adventure». Как получить устойчивый ответ?

Self-consistency (Wang et al., 2022) — на один вход генерируют N независимых CoT-ответов и берут самый частый финальный ответ (majority vote). Верные пути рассуждения сходятся к одному значению. Ошибочные чаще расходятся и редко набирают большинство.

Приёму нужны два условия:

1. **Дискретный ответ.** Голосуют по метке, числу или enum. Для свободного текста есть Universal Self-Consistency (Chen et al., 2023): самый согласованный ответ выбирает сама LLM.
2. **Разные ответы.** Пять одинаковых ответов — это пять оплаченных копий одного голоса.

Разнообразие обычно задаёт `temperature`, но этот рычаг есть не везде. На новых Claude sampling-параметры не принимаются, а новейшие модели OpenAI требуют убрать `temperature` из запроса. Насколько различаются ответы без него, измерьте на своём eval.

Цена — N× input и output, latency равна самому медленному из N параллельных вызовов. Input частично спасает prompt caching: у N вызовов общий prefix.

Доля голосов — грубая оценка уверенности. Три из пяти — слабый сигнал, как и ничья 2–2–1. Такой ответ можно отдать в fallback или человеку.

```csharp
var answers = await Task.WhenAll(Enumerable.Range(0, 5).Select(_ =>
    chat.GetResponseAsync<ThemeLabel>(messages, options, cancellationToken: ct)));

var winner = answers
    .Select(r => r.TryGetResult(out var label) ? label?.Theme : null)
    .OfType<string>()          // неразобранные ответы не голосуют
    .GroupBy(theme => theme)
    .MaxBy(g => g.Count());    // при ничьей MaxBy молча берёт первую группу
double voteShare = winner is null ? 0 : (double)winner.Count() / answers.Length;

public sealed record ThemeLabel(string Theme);
```

## Prompt Chaining

Один промпт разбирает запрос, ищет туры, оценивает их и пишет ответ, и всё делает средне. Разбить на несколько вызовов?

Prompt chaining — задача делится на шаги, выход одного вызова становится входом следующего. Между шагами работает код (gate): проверяет промежуточный результат и решает, нужен ли следующий шаг.

Anthropic пишет, что с adaptive thinking Claude проводит большую часть многошагового рассуждения сам. Явная цепочка полезна, когда нужно видеть промежуточные результаты или навязать структуру pipeline. Частый пример — self-correction: черновик → проверка по критериям → доработка.

Что даёт цепочка: у каждого шага свой промпт, своя схема и свой eval; на простой шаг можно поставить модель дешевле; ошибка локализуется в шаге. Чем платят: latency складывается, а ошибка первого шага течёт дальше, если gate её не поймал.

Учебный проект — AI-поиск по каталогу туров — устроен именно так. LLM разбирает запрос в фильтры, затем идёт поиск, затем отдельный LLM-шаг переранжирует кандидатов. Пустой результат поиска превращается в ответ «таких туров нет» прямо в коде.

```csharp
TourSearchFilters? filters = await filterExtractor.ExtractFiltersAsync(query, ct); // шаг 1: LLM
if (filters is null)
    return SearchOutcome.CannotParse(); // gate: разбор не удался

IReadOnlyList<TourDocument> candidates = await tourCatalog.LookupAsync(filters, ct); // поиск, не LLM
if (candidates.Count == 0)
    return SearchOutcome.NoTours(); // gate: следующий LLM-вызов не нужен

var ordered = await fitJudge.OrderByFitAsync(query, candidates, ct); // шаг 2: LLM
return SearchOutcome.ToursByFit(ordered);
```

Routing, parallelization и orchestrator-workers — в [[Agent Patterns]]. Чем цепочка отличается от agent loop, где шаги выбирает модель, — в [[AI Agents]].

## Role Prompting

«You are a senior travel consultant with 20 years of experience» — это что-то меняет?

Role prompting — роль модели в system prompt. По Anthropic, роль фокусирует поведение и тон, и помогает даже одно предложение.

Что роль даёт: тон, стиль, фокус на домене, уровень ответа под аудиторию. Чего не даёт: знаний. Zheng et al. (arXiv 2311.10054) проверили 4 семейства моделей на фактических вопросах: персоны в system prompt не улучшили качество, а эффект отдельной персоны во многом случаен.

Вместо длинной легенды дайте контекст: кто пользователь, что за продукт и зачем правило.

## Long-Context Placement

В промпт уходят описания 20 туров. Куда ставить документы, а куда вопрос?

Модели хуже находят факт в середине длинного контекста ([[LLM Fundamentals]]).

Совет Anthropic для длинных входов: документы — в начало, вопрос и инструкции — в конец. В их тестах вопрос в конце улучшал качество до 30%, особенно на нескольких документах. Каждый документ оборачивают в `<document>` с `<source>` и `<document_content>`. В `<source>` кладите стабильный id тура: ответ сможет сослаться на источник, а код — проверить ссылку. Ещё приём: сначала выписать цитаты в `<quotes>`, потом отвечать по ним.

OpenAI (гайд по GPT-4.1) советует ставить инструкции и в начале, и в конце контекста. Советы вендоров расходятся, поэтому раскладку выбирает eval.

Общие для всех запросов документы в начале ещё и кэшируются. Документы из retrieval меняются на каждом запросе, им кэш не помогает ([[RAG]]).

```csharp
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

1. **CoT поверх reasoning-модели.** «Think step by step» к reasoning-модели не нужен: она и так рассуждает. Глубину задают через effort.
2. **Обоснование после ответа.** Схема `{ "score", "reasoning" }`: оценка уже сгенерирована, когда начинается обоснование. Итог — лишние токены без влияния на ответ.
3. **Self-consistency.** Выигрыш: устойчивый дискретный ответ и оценка уверенности. Цена: N× токенов и latency самого медленного вызова; без разнообразия все N вызовов дают один голос.
4. **Prompt chaining.** Выигрыш: каждый шаг отдельно проверяется и меняется. Цена: latency складывается, а ошибка без gate проходит дальше. Разбор потерял фильтр страны, и rerank старательно упорядочил не те туры.
5. **Вопрос посреди документов.** «Инструкции → вопрос → 20 туров без разметки»: модель хуже находит факт и не может сослаться на тур.

## In Production

Типичная ошибка. LLM-rerank туров возвращает JSON: оценку релевантности и поле `reasoning`, добавленное, «чтобы модель думала».

Симптом первый: output-токены выросли, качество на eval не изменилось. Оценка генерируется раньше обоснования.

Симптом второй, на текущих Claude: поле `reasoning`, `thinking` или `trace` в JSON может вызвать отказ `reasoning_extraction`. Отказ приходит с HTTP 200, ответ может не соответствовать схеме, а токены оплачены. В .NET это выглядит как `TryGetResult`, вернувший `false` на части запросов.

```csharp
// ❌ BAD: оценка до обоснования; на текущих Claude поле Reasoning может вызвать refusal
public sealed record TourRelevanceV1(int RelevanceScore, string Reasoning);

// ✅ GOOD (текущие Claude): рассуждает adaptive thinking, в JSON — цитаты до оценки
public sealed record TourRelevanceV2(string[] CatalogQuotes, int RelevanceScore);
```

Исправление зависит от модели:

1. **Текущие Claude.** Поле рассуждения убрать, глубину задать adaptive thinking и `effort`. Если нужно объяснение, просить короткое объяснение или доказательства — здесь цитаты из описания тура.
2. **Модели, которые принимают обоснование в JSON.** Поле обоснования поставить первым и сделать required.

Что новая схема лучше, доказывает eval до и после на одном наборе ([[LLM Evaluation]]).

## Questions

> [!qard]- Что такое chain-of-thought, почему он помогает, и когда его не нужно просить?
> CoT — модель пишет промежуточные шаги до ответа: через примеры с рассуждением или фразой «Let's think step by step».
> Помогает, потому что модель генерирует слева направо, и ответ опирается на уже написанные шаги. Цена — output-токены и latency.
> Reasoning-моделям CoT-подсказки не нужны: они рассуждают сами, глубину задают effort и adaptive thinking.

> [!qard]- Как работает self-consistency, и для каких задач он не подходит?
> N независимых CoT-ответов на один вход, итог — самый частый ответ. Доля голосов даёт грубую уверенность.
> Не подходит для свободного текста (там Universal Self-Consistency) и бесполезен без разнообразия ответов. Цена — N× токенов и latency самого медленного вызова.

> [!qard]- В structured output есть поля `reasoning` и `answer`. Важен ли их порядок?
> Важен: модель пишет ключи в порядке схемы, и поле после ответа на ответ не влияет. У Anthropic required-поля идут первыми, поэтому optional `reasoning` уедет в конец.
> На текущих Claude поле `reasoning` может дать отказ `reasoning_extraction` с оплаченными токенами. Там рассуждает adaptive thinking, а в JSON просят цитаты или короткое объяснение.

> [!qard]- Когда разбивать задачу на цепочку промптов, а когда оставить один вызов?
> Цепочка — когда шаги разные по природе (разбор, поиск, ранжирование) или код между шагами решает, идти ли дальше. Пустой поиск — ответ «таких туров нет» без следующего LLM-вызова.
> Цена — сумма latency и ошибка первого шага, которая течёт дальше без gate. Один вызов оставляют, когда модель с adaptive thinking справляется сама.

> [!qard]- Где в промпте размещать длинные документы и вопрос?
> По Anthropic: документы в начало, в тегах с `<source>`, вопрос в конец; в их тестах это давало до 30%. Причина — модели хуже используют середину длинного контекста.
> OpenAI советует инструкции и до, и после контекста, так что раскладку проверяет eval. Общие документы в начале ещё и кэшируются.

## Related

- [[Prompt Engineering]] — хаб: роли, few-shot, schema mode, retry, кэш.
- [[LLM Fundamentals]] — reasoning effort, adaptive thinking, lost in the middle.
- [[LLM Internals]] — почему генерация идёт слева направо.
- [[Agent Patterns]] — routing, parallelization, orchestrator-workers, evaluator-optimizer.
- [[AI Agents]] — цепочка против agent loop.
- [[RAG]] — порядок найденных кусков и ссылки на источники.
- [[LLM Evaluation]] — как доказать, что приём помог.
- [[Sampling]] — temperature и разнообразие ответов.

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
