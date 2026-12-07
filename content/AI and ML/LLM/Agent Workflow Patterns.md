---
publish: true
title: Agent Workflow Patterns
created: 2026-12-07
modified: 2026-12-07T14:44:30.647Z
published: 2026-12-07T14:44:30.647Z
tags:
  - llm
  - ai-engineering
  - ai-agents
summary: Как в коде устроены prompt chaining, parallelization, evaluator-optimizer и orchestrator-workers, где каждый ломается, чем ReAct отличается от plan-and-execute и когда multi-agent окупает свои токены.
status: done
---

> [!summary]
> Tool calling, agent loop с условиями остановки, разница workflow и agent и routing разобраны в [[AI Agents and Tool Calling]]. Здесь — как каждый паттерн workflow собирается в коде и где ломается, ReAct против plan-and-execute и когда multi-agent окупается.
> Senior выбирает самый простой паттерн, который решает задачу, и ставит потолок везде, где модель решает, сколько вызовов сделать.

## Prompt Chaining

Один большой промпт разбирает запрос, ищет и пишет ответ, и качество скачет от запроса к запросу. Почему цепочка из трёх маленьких вызовов надёжнее?

Prompt chaining делит задачу на фиксированную последовательность шагов. Каждый вызов LLM получает на вход выход предыдущего. Цель — обменять задержку на точность: у каждого вызова задача проще. Вызовы идут подряд, поэтому задержки складываются.

Между шагами ставят `gate` — программную проверку промежуточного результата. Проверяют схему, значения и то, относится ли запрос к турам вообще. Не прошло — цепочка останавливается, повторяет шаг один раз или уходит на запасной путь. `TryGetResult` возвращает `false`, если типизированный результат не получился, и не бросает исключение.

```csharp
// Шаг 1: модель превращает свободный текст в структуру
ChatResponse<TourQuery> parsed = await chat.GetResponseAsync<TourQuery>(userText, cancellationToken: ct);

// Gate: следующий вызов не тратится на мусор
if (!parsed.TryGetResult(out TourQuery? query) || !QueryGate.IsValid(query))
    return await catalog.KeywordFallbackAsync(userText, ct); // запасной путь без LLM

// Шаг 2: обычный код, не модель
IReadOnlyList<TourHit> candidates = await catalog.FindAsync(query, ct);

// Шаг 3: модель только переставляет то, что нашёл код
return await ranker.OrderAsync(userText, candidates, ct);
```

Senior-деталь: ошибки шагов накапливаются. Если шаги ошибаются независимо, вероятности успеха перемножаются: три шага по 95% дают около 86% на всю цепочку (0.95³ ≈ 0.857). Это иллюстрация, а не закон, но вывод верный: у каждого шага свой gate и свой eval.

AI-поиск учебного проекта — ровно такая цепочка. Модель разбирает запрос, код ищет кандидатов в pgvector, модель делает rerank, а ответ проходит gates в коде. Цифры — в [[RAG and Grounding]] и [[Reranking]].

| Паттерн | Кто выбирает путь | Когда подходит | Что дорого |
|---|---|---|---|
| Prompt chaining | код, шаги фиксированы | задача делится на известные шаги | задержка: вызовы подряд |
| Parallelization | код | независимые подзадачи или нужна уверенность | N вызовов вместо одного |
| Orchestrator-workers | LLM-оркестратор | подзадачи зависят от входа | число воркеров решает модель |
| Evaluator-optimizer | код плюс оценщик | есть чёткие критерии качества | раунды переписывания |

## Parallelization

Ответ надо и сгенерировать, и проверить guardrail-моделью. Последовательно это две задержки подряд. Как сделать за одну, и что делать, если вызовы разошлись во мнениях?

Anthropic называет два варианта: **sectioning** — независимые подзадачи идут параллельно, и **voting** — одна и та же задача запускается несколько раз, ответы агрегируются.

Пример sectioning — guardrail: один вызов отвечает на запрос, другой в это время проверяет сам запрос. По Anthropic, это обычно работает лучше, чем один вызов, который делает и то, и другое.

```csharp
// ❌ BAD: две задержки подряд
GuardVerdict verdict = await guard.ScreenAsync(question, ct);
string reply = await writer.DraftReplyAsync(question, ct);

// ✅ GOOD: оба вызова стартуют сразу
Task<GuardVerdict> guardTask = guard.ScreenAsync(question, ct);
Task<string> replyTask = writer.DraftReplyAsync(question, ct);
await Task.WhenAll(guardTask, replyTask); // задержка = max, а не сумма; стоимость = сумма
return (await guardTask).IsSafe ? await replyTask : CannotAnswerText;
```

`Task.WhenAll` завершается, когда завершились все задачи. Если одна упала, общая задача тоже падает и несёт все исключения. Отсюда арифметика: ждём самый медленный вызов, а платим за оба.

Пример voting у Anthropic — проверка кода на уязвимости несколькими разными промптами. Порог голосов балансирует false positives и false negatives. Это продуктовое решение. Правило «блокировать, если отметил хоть один» ловит больше, но чаще поднимает ложную тревогу. Вариант voting для рассуждений — self-consistency: несколько путей рассуждения и самый согласованный ответ, подробнее в [[Prompt Techniques]].

Senior-деталь: параллельные вызовы делят один rate limit. У Anthropic лимиты считаются в RPM, input TPM и output TPM на уровне организации, а превышение любого даёт 429. У OpenAI лимиты заданы на организацию и проект, и срабатывает тот, что кончился первым. Широкий fan-out быстро упирается в лимит, поэтому число одновременных вызовов ограничивают через `SemaphoreSlim`. Повторы и backoff — в [[LLM in Production]].

## Evaluator-Optimizer

Модель написала описание тура и ошиблась в цене. Попросить её же проверить и переписать — это работает?

Evaluator-optimizer — цикл: один вызов генерирует ответ, другой оценивает его и даёт обратную связь. Шаги:

1. Генератор пишет черновик.
2. Оценщик проверяет черновик по критериям.
3. Конкретная причина отказа уходит генератору.
4. Генератор переписывает. Цикл кончается на успехе, на лимите раундов или когда раунд ничего не улучшил.

Когда подходит. Предусловие — чёткие критерии оценки. Два признака хорошего случая по Anthropic: ответ заметно лучше, когда человек формулирует замечания, и модель сама может дать такие замечания.

Оценщик бывает трёх видов, от сильного к слабому:

1. **Код.** Цена, даты, id, длина. Детерминированно и бесплатно.
2. **Отдельная модель-судья.** Понимает смысл, но стоит вызова и сама ошибается, см. [[LLM-as-a-Judge]].
3. **Та же модель критикует себя.** Self-Refine: одна LLM генерирует, даёт обратную связь и переписывает; на 7 задачах в среднем около +20% абсолютных к одношаговой генерации. Но на задачах рассуждения без внешнего сигнала это ненадёжно — ниже.

```csharp
for (var round = 1; round <= MaxRounds; round++)
{
    ChatResponse response = await chat.GetResponseAsync(history, cancellationToken: ct);
    string draft = response.Text;

    IReadOnlyList<string> issues = checker.FindIssues(draft, tour); // код: цена, даты, длина
    if (issues.Count == 0) return draft;

    history.Add(new ChatMessage(ChatRole.Assistant, draft)); // модель увидит свой черновик
    // без причины модель получит тот же вход и повторит ошибку
    history.Add(new ChatMessage(ChatRole.User, $"Rejected: {string.Join("; ", issues)}. Fix only these."));
}
return TourDescriptionTemplate.Build(tour); // раунды кончились: шаблон из фактов
```

Senior-деталь: самопроверка без внешнего сигнала слабая. Huang et al. (2023) показали на задачах рассуждения: без внешней обратной связи модели плохо исправляют свои ответы, а иногда после «исправления» становятся хуже. Ценность цикла — во внешнем сигнале: упавшая проверка, тест, результат tool. Поэтому цену проверяет код, а не та же модель.

## ReAct and Plan-and-Execute

На собеседовании: «Что такое ReAct?» И откуда в ответе модели берётся строка `Action:`?

ReAct (Yao et al., arXiv 2210.03629, версия ICLR camera-ready) — модель чередует рассуждения и действия. В промптах статьи шаги помечены `Thought`, `Action` и `Observation`. Thought не меняет среду, поэтому наблюдения после него нет. Observation приходит из среды.

```text
Thought 1: Нужны туры по Италии в мае до $2000.
Action 1: find_tours[Italy, May, max 2000]
Observation 1: tour-101, tour-205, tour-318
Thought 2: Цены близкие, сравню длительность.
Action 2: tour_specs[tour-101, tour-205, tour-318]
Observation 2: 7 дней / 9 дней / 8 дней
Thought 3: tour-205 даёт больше дней за те же деньги.
Action 3: finish[tour-205]
```

Каждую строку `Observation` пишет ваш код по результату вызова, а не модель. Если модель сама допишет Observation, она выдумает факт.

Зачем чередовать. По сравнению с одним рассуждением (chain-of-thought) действия приносят внешние факты. На HotpotQA и FEVER ReAct снимает типичные для CoT галлюцинации и накопление ошибок. По сравнению с одними действиями мысли дают план и восстановление после неудачного шага. На ALFWorld и WebShop ReAct обошёл imitation и RL-методы на 34% и 10% абсолютного success rate.

В статье действие — текстовая строка вида `Search[...]`, которую разбирал код. С native tool calling тот же шаг приходит структурированным вызовом tool. Agent loop из хаба работает по тому же принципу: подумать, вызвать tool, прочитать результат.

Plan-and-execute — другой порядок. Модель один раз пишет весь план, шаги выполняет код или дешёвые вызовы, а модель зовут снова только для перепланирования или финального ответа. Обычно это меньше вызовов LLM и план, который можно показать или одобрить до запуска. Платите жёсткостью: если наблюдение меняет картину, план устарел. Один опубликованный вариант — ReWOO: рассуждение отделено от наблюдений, на HotpotQA в 5 раз эффективнее по токенам и на 4% точнее.

Правило выбора: ReAct — когда следующий шаг зависит от того, что вернул прошлый tool. Plan-and-execute — когда шаги предсказуемы, а важны стоимость или проверяемость плана.

## Orchestrator-Workers and Multi-Agent

Пользователь просит «сравни туры по Италии и Испании под мой бюджет». Подзадачи заранее неизвестны. Чем это отличается от parallelization, и стоит ли заводить пять агентов?

Orchestrator-workers: центральная LLM на лету делит задачу, раздаёт части воркерам и собирает их результаты. Ключевое отличие от parallelization — подзадачи не заданы заранее, их выбирает оркестратор под конкретный вход. В коде это четыре шага:

1. Оркестратор возвращает план как structured output.
2. Код проверяет план и ставит потолок на число шагов.
3. Воркеры работают, часто параллельно, каждый со своим узким контекстом.
4. Последний вызов сводит результаты в ответ.

Воркер видит только свой brief. Anthropic: каждому subagent нужны цель, формат вывода, указания, какими tools и источниками пользоваться, и чёткие границы задачи. Размытый brief даёт дублирование: два воркера ищут одно и то же, а третью часть не ищет никто.

```csharp
ChatResponse<TripPlan> planResponse = await chat.GetResponseAsync<TripPlan>(comparisonRequest, cancellationToken: ct);

public sealed record TripPlan(TourBrief[] Briefs);

// это весь контекст воркера: чего нет в brief, того воркер не знает
public sealed record TourBrief(
    string Objective,      // «туры по Италии в мае до $2000»
    string OutputFormat,   // «JSON: tourId, price, days»
    string[] AllowedTools, // ["find_tours"]
    string Boundaries);    // «только Италия: Испанию ищет другой воркер»
```

Multi-agent — когда воркер сам полноценный агент со своим циклом. Так устроена исследовательская система Anthropic (пост июня 2025): lead agent координирует и раздаёт задачи subagents. Связка из lead на Claude Opus 4 и subagents на Claude Sonnet 4 обошла одиночный Claude Opus 4 на 90.2% на внутреннем research eval.

Цена в токенах. Агенты обычно тратят примерно в 4 раза больше токенов, чем чат, а multi-agent системы — примерно в 15 раз. В оценке BrowseComp одно только использование токенов объяснило 80% разброса результатов.

Контраргумент — пост Cognition «Don't Build Multi-Agents». Принципы: делиться контекстом и полными трассами агентов, а не отдельными сообщениями; действия несут неявные решения, и конфликтующие решения дают плохой результат. В их примере два subagent действовали по противоречащим допущениям, которых никто не задал заранее.

Anthropic сама пишет, что multi-agent плохо подходит, когда агентам нужен общий контекст или между ними много зависимостей. В большинстве задач программирования, например, меньше по-настоящему параллельных подзадач, чем в исследовании.

Вывод автора: multi-agent окупается на дорогих задачах с широким параллельным поиском. Иначе — один агент или workflow. Готовые оркестрации (Sequential, Concurrent, Handoff, Group Chat, Magentic в Microsoft Agent Framework) — в [[Agent Frameworks in .NET]].

## Pitfalls & Trade-offs

1. **Fan-out без потолка.** Число воркеров выбирает оркестратор, и никто его не ограничивает. Стоимость и 429 растут вместе с фантазией модели. Решение: лимит в коде, `SemaphoreSlim` на параллелизм, бюджет токенов на запрос.
2. **Самопроверка как единственная проверка.** Та же модель оценивает свой черновик и пропускает свою же ошибку в цене. Решение: внешний сигнал — код, тесты, другая модель. Судья ловит ошибки смысла, но стоит вызова и имеет свои перекосы.
3. **Цикл evaluator-optimizer не сходится.** Критерий, который генератор выполнить не может, и черновик качается туда-сюда до лимита раундов. Решение: максимум раундов, выход при «раунд ничего не улучшил», шаблон, метрика доли шаблонов.
4. **Multi-agent там, где хватит одного агента.** Выигрыш: параллельный широкий поиск и изолированные контексты. Цена: около 15× токенов к чату, конфликтующие решения агентов, сложная трассировка ([[LLM Observability]]) и injection, который переходит от агента к агенту ([[Prompt Injection]]).

## In Production

Типичная ошибка, не код проекта. Помощник сравнивает туры по схеме orchestrator-workers. Оркестратор возвращает план, код запускает по агенту-воркеру на каждый шаг плана.

На простой вопрос «есть ли туры в Италии в мае?» план выходит на дюжину шагов: по воркеру на регион и месяц. Симптомы: стоимость запроса вырастает на порядок, p95 задержки равна самому медленному из многих воркеров, общий rate limit отвечает пачками 429.

Anthropic описывает тот же сбой: ранние версии их агентов запускали 50 subagents на простые запросы. Исправили правилами масштаба усилий в промпте: простой поиск факта — 1 агент и 3–10 вызовов tools, прямое сравнение — 2–4 subagents по 10–15 вызовов, сложное исследование — больше 10 subagents с чётко разделёнными обязанностями. Но промпт задаёт норму, а не гарантирует её, поэтому потолок ставит код.

```csharp
// plan — TripPlan, уже прошедший TryGetResult
// ❌ BAD: сколько шагов придумал оркестратор, столько агентов и стартует
WorkerReport[] reports = await Task.WhenAll(plan.Briefs.Select(b => RunWorkerAsync(b, ct)));

// ✅ GOOD
if (plan.Briefs.Length > MaxWorkers) // лимит в коде: промпт просит, код гарантирует
    return await soloAgent.ReplyAsync(question, ct); // план отклонён: отвечает один агент

using var workerSlots = new SemaphoreSlim(MaxConcurrency); // не больше N воркеров одновременно
WorkerReport[] reports = await Task.WhenAll(plan.Briefs.Select(async brief =>
{
    await workerSlots.WaitAsync(ct);
    try
    {
        // бюджет проверяется перед каждым воркером: кончился — воркер не стартует
        return tokenBudget.IsExhausted ? WorkerReport.Skipped(brief) : await RunWorkerAsync(brief, ct);
    }
    finally { workerSlots.Release(); } // SemaphoreSlim не следит за парой WaitAsync/Release сам
}));
```

Ещё раньше router из хаба отправляет простой вопрос в обычную поисковую цепочку, и оркестратор не запускается вовсе.

## Questions

> [!qard]- Какие паттерны workflow вы знаете и как выбрать между ними?
> Prompt chaining, routing, parallelization, orchestrator-workers, evaluator-optimizer. Выбор по тому, кто знает путь: шаги известны — chaining; вход определяет ветку — routing; независимые части — parallelization; части зависят от входа — orchestrator-workers; есть чёткий критерий качества — evaluator-optimizer.
> Начинают с самого простого. Каждый паттерн добавляет вызовы, задержку или и то, и другое, поэтому усложнение должно окупаться на eval.

> [!qard]- Чем orchestrator-workers отличается от parallelization?
> В parallelization подзадачи задал код заранее. В orchestrator-workers их выбирает LLM-оркестратор под конкретный вход, раздаёт воркерам и сводит результаты.

> [!qard]- Что такое ReAct, и чем он отличается от plan-and-execute?
> ReAct чередует Thought, Action и Observation: модель рассуждает, вызывает действие, читает результат из среды и решает следующий шаг. Observation пишет код, а не модель. С native tool calling Action приходит структурированным вызовом tool, и agent loop работает по тому же принципу.
> Plan-and-execute пишет весь план один раз, а шаги выполняет код или дешёвые вызовы. Обычно это дешевле и проверяемее, но жёстче: неожиданное наблюдение требует перепланирования. ReAct — когда следующий шаг зависит от результата прошлого.

> [!qard]- Может ли модель проверить сама себя? Когда evaluator-optimizer действительно улучшает ответ?
> Без внешнего сигнала — плохо: на задачах рассуждения самокоррекция часто не помогает и иногда ухудшает ответ (Huang et al., 2023). Работает, когда есть чёткие критерии и внешний сигнал: упавшая проверка кода, тест, результат tool.
> Оценщик-код детерминирован и бесплатен, судья понимает смысл, но стоит вызова. Цикл ограничен раундами, а в конце есть шаблон.

> [!qard]- Когда multi-agent система оправдана, а когда это дорогая ошибка?
> Оправдана на дорогих задачах с широким параллельным поиском: у Anthropic multi-agent обошёл одиночного агента на 90.2% на их research eval. Цена — около 15× токенов к чату.
> Ошибка — когда агентам нужен общий контекст или много зависимостей: параллельные агенты не видят решений друг друга и действуют по противоречащим допущениям. Тогда лучше один агент или workflow.

> [!qard]- Вы запускаете N LLM-вызовов параллельно. Как удержать стоимость, задержку и rate limits под контролем?
> Задержка равна самому медленному вызову, стоимость — сумме всех, а лимиты RPM и TPM общие на организацию. Поэтому: потолок N в коде, `SemaphoreSlim` на одновременные вызовы, бюджет токенов на запрос, backoff на 429.
> Если N выбирает модель, план проверяется до запуска. Простые запросы router отправляет в дешёвый путь раньше.

## Related

- [[AI Agents and Tool Calling]] — tool calling, agent loop, workflow vs agent, routing.
- [[Prompt Techniques]] — CoT, self-consistency, prompt chaining как техника промпта.
- [[Agent Frameworks in .NET]] — готовые оркестрации и handoff.
- [[LLM-as-a-Judge]] — рубрики и перекосы модели-судьи.
- [[RAG and Grounding]] — gates, retry и шаблон в поисковой цепочке.
- [[Reranking]] — шаг rerank в цепочке поиска.
- [[Prompt Engineering and Structured Output]] — схема и валидация structured output.
- [[LLM in Production]] — 429, backoff, бюджеты.
- [[LLM Observability]] — трассы шагов агентов.
- [[Prompt Injection]] — injection между агентами.

## References

- Anthropic — Building effective agents: https://www.anthropic.com/engineering/building-effective-agents
- Anthropic — How we built our multi-agent research system: https://www.anthropic.com/engineering/multi-agent-research-system
- Cognition — Don't Build Multi-Agents: https://cognition.com/blog/dont-build-multi-agents
- Yao et al. — ReAct: Synergizing Reasoning and Acting in Language Models: https://arxiv.org/abs/2210.03629
- Xu et al. — ReWOO: https://arxiv.org/abs/2305.18323
- Madaan et al. — Self-Refine: https://arxiv.org/abs/2303.17651
- Huang et al. — Large Language Models Cannot Self-Correct Reasoning Yet: https://arxiv.org/abs/2310.01798
- Wang et al. — Self-Consistency Improves Chain of Thought Reasoning: https://arxiv.org/abs/2203.11171
- Anthropic — Rate limits: https://platform.claude.com/docs/en/api/rate-limits
- OpenAI — Rate limits: https://developers.openai.com/api/docs/guides/rate-limits
- Microsoft Learn — Task.WhenAll: https://learn.microsoft.com/en-us/dotnet/api/system.threading.tasks.task.whenall
- Microsoft Learn — SemaphoreSlim: https://learn.microsoft.com/en-us/dotnet/api/system.threading.semaphoreslim
- Microsoft Learn — GetResponseAsync<T>: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatclientstructuredoutputextensions.getresponseasync
- Microsoft Learn — ChatResponse<T>.TryGetResult: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatresponse-1.trygetresult
- Microsoft Learn — Agent Framework orchestrations: https://learn.microsoft.com/en-us/agent-framework/workflows/orchestrations/
