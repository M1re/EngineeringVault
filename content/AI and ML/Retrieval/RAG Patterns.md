---
publish: true
title: RAG Patterns
created: 2026-12-07
modified: 2026-12-08T14:13:58.364Z
published: 2026-12-08T14:13:58.364Z
tags:
  - rag
  - ai-engineering
  - ai-agents
  - information-retrieval
summary: "Что делать, когда одного прохода RAG мало: multi-hop decomposition, agentic RAG с search tool, проверка выдачи в духе Self-RAG и CRAG, GraphRAG для вопросов обо всём корпусе — и сколько стоит каждый паттерн."
status: done
order: 13
prereqs:
  - "[[RAG]]"
  - "[[AI Agents]]"
  - "[[Query Rewriting]]"
---

> [!summary]
> Hub [[RAG]] разбирает один проход: retrieve → context → generate → gates.
> Эта заметка о том, что делать, когда одного прохода мало: несколько поисков, модель, которая сама решает искать, проверка найденного до ответа и граф для вопросов обо всём корпусе.
> Каждый паттерн добавляет вызовы LLM и задержку, поэтому его включают только для типа запросов, где eval показывает выигрыш.

## Beyond Single-Pass RAG

Почему RAG, который отлично отвечает «туры по Японии в апреле», ломается на «что дешевле в апреле — Япония или Перу?»

Single-pass RAG ([[RAG]]) — один поиск, top-k в промпт, один ответ. Он предполагает две вещи: один запрос находит всё нужное, и найденное релевантно.

Три сбоя, которые один проход не чинит:

1. **Ответ требует фактов из нескольких поисков.** Top-5 по одному запросу может целиком уйти в Японию, и про Перу модели сравнивать нечего.
2. **Поиск вернул мусор.** Модель не знает, что контекст плохой, и уверенно пишет ответ по нерелевантным турам.
3. **Вопрос обо всём корпусе.** «Главные темы отзывов за год» не живут в пяти chunks.

Паттерны различаются тем, **кто решает искать снова**. В multi-hop decomposition и CRAG решает код. В agentic RAG и Self-RAG решает модель. GraphRAG меняет сам индекс.

| Паттерн | Что чинит | Кто решает | Цена |
|---|---|---|---|
| Multi-hop decomposition | факты из нескольких поисков | код по плану от LLM | вызов на план + N поисков + вызов на ответ |
| Agentic RAG | follow-up, multi-hop, переформулировки | модель | несколько вызовов LLM, задержка непредсказуема |
| Self-RAG | мусор в выдаче, неподкреплённый ответ | дообученная модель | своя обученная модель |
| CRAG | мусор в выдаче | код по оценке evaluator | ещё одна модель на критическом пути |
| GraphRAG | вопросы обо всём корпусе | никто: меняется индекс | LLM по всему корпусу при индексации |

Платить за сложный путь на каждом запросе не обязательно. Adaptive-RAG ставит перед RAG маленькую LM, обученную предсказывать сложность запроса. Она выбирает: без retrieval, один проход или итеративный retrieval. В продукте та же идея — routing простых вопросов в дешёвый путь ([[AI Agents]], [[Model Routing]]).

Начинают с одного прохода ([[AI Agents]]). Паттерн добавляют для конкретного типа запросов, когда [[LLM Evaluation]] показывает выигрыш.

## Multi-Hop Retrieval

Второй поиск зависит от того, что нашёл первый. Как это собрать, если один запрос не находит ответ?

`Multi-hop question` — вопрос, ответ на который требует фактов из двух и более документов. Часто второй поиск использует результат первого: «гид тура X — какие ещё туры он ведёт?». Сначала находят гида, потом его туры. Авторы IRCoT формулируют это так: что искать, зависит от того, что уже выведено.

Decomposition раскладывает вопрос на шаги:

1. LLM разбивает вопрос на sub-questions и возвращает их как structured output.
2. Независимые sub-questions код запускает параллельно: «Япония в апреле» и «Перу в апреле».
3. Зависимые идут последовательно: результат первого подставляется во второй.
4. Финальный вызов LLM собирает ответ из фактов всех поисков.

```csharp
// ICatalogSearch.SearchAsync(string query, CancellationToken ct = default, bool relaxFilters = false)
//   → IReadOnlyList<CatalogHit>; CatalogHit(int TourId, string Title, string Country, decimal Price)
public sealed record SubQuestionPlan(string[] Questions);

public sealed class MultiHopSearch(IChatClient chat, ICatalogSearch search)
{
    private const int MaxSubQuestions = 4;

    public async Task<IReadOnlyList<CatalogHit>[]> SearchAsync(string question, CancellationToken ct)
    {
        ChatResponse<SubQuestionPlan> response = await chat.GetResponseAsync<SubQuestionPlan>(
            [new(ChatRole.System, "Split the question into independent tour searches. Copy every budget and exclusion into each one."), // плюс фильтры из intent в коде — промпт их не гарантирует
             new(ChatRole.User, question)],
            cancellationToken: ct);
        if (!response.TryGetResult(out SubQuestionPlan? plan) || plan is null || plan.Questions.Length == 0)
            return [await search.SearchAsync(question, ct)]; // план не разобрался: один поиск по исходному вопросу
        if (plan.Questions.Length > MaxSubQuestions)
            plan = plan with { Questions = plan.Questions[..MaxSubQuestions] }; // потолок держит код, а не промпт
        // «Япония в апреле» и «Перу в апреле» независимы: задержка = самый медленный поиск
        return await Task.WhenAll(plan.Questions.Select(q => search.SearchAsync(q, ct)));
    }
}
```

`GetResponseAsync<T>` просит у модели ответ по схеме `T`. `TryGetResult` возвращает `false`, если результат не получился, и код уходит в fallback.

Multi-query из [[Query Rewriting]] переформулирует **тот же** вопрос, чтобы не промахнуться словами. Decomposition задаёт **разные** вопросы, потому что ответ собирается из разных фактов.

IRCoT не строит план заранее: поиск чередуется с шагами chain-of-thought, и каждое новое предложение рассуждения становится следующим запросом.

Нужны два потолка: на число sub-questions и на число hops. И каждый sub-question несёт условия пользователя: «туры в Перу» без «до \$2000» вернут то, что пользователь уже отсёк.

## Agentic RAG

А если просто дать модели search tool — пусть сама решает, что и сколько раз искать?

Термин `Agentic RAG` ввёл обзор Singh et al.: автономные агенты встраиваются в RAG pipeline и сами управляют стратегией retrieval. На практике поиск становится tool в agent loop ([[AI Agents]]). Модель пишет запрос и фильтры, читает результат и решает: искать снова или отвечать.

Выигрыш: follow-up, multi-hop и переформулировки обрабатываются без отдельных стадий. Отдельный переписчик follow-up не нужен ([[Query Rewriting]]).

Цена: несколько вызовов LLM на вопрос, задержка и стоимость непредсказуемы (одна реплика — один поиск, другая — пять), а без trace не видно, какие запросы писала модель ([[LLM Observability]]).

Grounding не меняется. Результаты tool и есть контекст. Ответ ссылается на id туров, а код сверяет их со всем, что вернули tools, — те же gates, что в [[RAG]].

```csharp
IChatClient agent = new ChatClientBuilder(innerClient)
    .UseFunctionInvocation(configure: c => c.MaximumIterationsPerRequest = 4) // потолок раундов: модель не ищет бесконечно
    .Build();

var options = new ChatOptions
{
    Tools = [AIFunctionFactory.Create(catalogTool.SearchAsync, "catalog_search",
        "Search the tour catalog by text, country and month. Returns tours with ids or an explicit 'no tours match' message.")],
};
ChatResponse answer = await agent.GetResponseAsync(messages, options, ct);
```

`AIFunctionFactory.Create` превращает метод в `AIFunction` с именем и описанием для модели; список tools лежит в `ChatOptions.Tools`. `UseFunctionInvocation` добавляет в pipeline `FunctionInvokingChatClient` — готовый agent loop ([[AI Agents]]).

`MaximumIterationsPerRequest` ограничивает число таких раундов, по умолчанию 40. Исключения на потолке нет. По исходному коду клиент убирает tools из запроса, делает ещё один вызов модели и возвращает её ответ. На потолке модель отвечает без поиска, и это должны поймать gates.

Tool возвращает компактные факты с id, а пустую выдачу — явным сообщением, не пустым списком. Как агент планирует шаги (ReAct, plan-and-execute), разобрано в [[Agent Patterns]].

## Self-RAG and CRAG

Поиск вернул пять нерелевантных туров. Как заметить это до того, как модель напишет по ним уверенный ответ? Общая идея обоих паттернов: оценить найденное (а Self-RAG — ещё и свой ответ) и действовать по вердикту, прежде чем ответ увидит пользователь.

**Self-RAG** (Asai et al.) учит одну модель самой решать, когда искать, и критиковать себя специальными reflection tokens. Их четыре вида:

- `Retrieve` — искать ли сейчас;
- `IsRel` — даёт ли passage полезную информацию для вопроса;
- `IsSup` — подкреплён ли ответ passage;
- `IsUse` — полезен ли ответ (оценка от 5 до 1).

Это обучение, а не промпт. GPT-4 размечает примеры, и это знание дистиллируют в модель-критика. Критик офлайн вставляет reflection tokens в обучающий корпус. На нём обучают генератор, и на inference он пишет tokens сам, без критика. С API-моделью так нельзя, переносится только идея: отдельные grader-вызовы «релевантен ли документ», «подкреплён ли ответ».

**CRAG** (Yan et al.) генератор не трогает. Лёгкий retrieval evaluator — дообученный T5-large — оценивает выдачу для запроса. По оценке выбирается действие:

- **Correct** — хотя бы один документ выше верхнего порога. Документы режут на knowledge strips, нерелевантные strips выбрасывают, остальное собирают обратно.
- **Incorrect** — все документы ниже нижнего порога. Выдачу выбрасывают и ищут в web.
- **Ambiguous** — всё остальное. Знания из обоих путей объединяют.

Для закрытого каталога web search не подходит: факты о турах должны приходить из наших данных. Практическая версия: grader отсеивает hits (score из [[Reranking]] или дешёвый LLM yes/no на документ). Ничего не осталось — одна попытка с ослабленными фильтрами. Снова пусто — шаблон «ничего не подходит» без генерации.

```csharp
// grader.KeepRelevantAsync(query, hits, ct) → List<CatalogHit>; answerer.AnswerAsync(query, hits, ct) → string
// NoMatchReply.For(string query) → string — шаблонный ответ без LLM

// ❌ BAD: всё, что вернул поиск, уходит в генерацию — модель пишет по мусору
public async Task<string> AnswerNaiveAsync(string query, CancellationToken ct) =>
    await answerer.AnswerAsync(query, await search.SearchAsync(query, ct), ct);

// ✅ GOOD: сначала оценка выдачи, потом действие по вердикту
public async Task<string> AnswerAsync(string query, CancellationToken ct)
{
    List<CatalogHit> relevant = await grader.KeepRelevantAsync(query, await search.SearchAsync(query, ct), ct);
    if (relevant.Count == 0) // одна попытка шире, не цикл
        relevant = await grader.KeepRelevantAsync(query, await search.SearchAsync(query, ct, relaxFilters: true), ct);
    if (relevant.Count == 0)
        return NoMatchReply.For(query); // пустой релевантный набор: шаблон, выдумывать некому
    return await answerer.AnswerAsync(query, relevant, ct);
}
```

## GraphRAG

«Какие темы чаще всего встречаются в отзывах за год?» — какой из top-5 chunks на это ответит?

Это global, или sensemaking, вопрос: ответ размазан по всему корпусу. Статья Microsoft о GraphRAG прямо говорит, что RAG не справляется с глобальными вопросами вроде «What are the main themes in the dataset?». Vector top-k вернёт пять локальных кусков и упустит картину.

GraphRAG переносит работу в индексацию. Порядок по документации:

1. Документы режут на text units.
2. LLM извлекает из каждого text unit сущности и связи.
3. Подграфы сливаются в один knowledge graph.
4. Community detection (Hierarchical Leiden) группирует тесно связанные сущности в иерархию communities.
5. LLM заранее пишет summary для каждой community.

```mermaid
flowchart LR
    A[Text units] --> B[LLM: entities + relationships]
    B --> C[Knowledge graph]
    C --> D[Communities]
    D --> E[LLM: community summaries]
    E --> F[Global search: map-reduce]
    F --> G[Final answer]
```

Запросов два вида:

- **Global search** — map-reduce по community summaries. Map даёт частичные ответы по пачкам summaries, reduce сводит самые важные пункты в один финальный.
- **Local search** — находит сущности, близкие к вопросу, и от них идёт к соседям: связанным сущностям, связям, отчётам communities.

Цена — индексация: LLM проходит по всему корпусу. Документация предупреждает, что GraphRAG может потребить много LLM-ресурсов, и советует начинать с маленького набора и дешёвых моделей. Корпус изменился — граф и summaries надо пересчитать, иначе они устаревают.

GraphRAG окупается на больших неструктурированных корпусах с глобальными вопросами: отчёты, отзывы, исследования. Для каталога туров он лишний. Связи уже лежат в SQL-таблицах, и «туры того же гида» отвечает обычный join — без графа и без LLM при индексации.

## Pitfalls & Trade-offs

1. **Пустая выдача как `[]`.** Модель читает пустой список как «переформулируй» и ищет снова, пока не упрётся в потолок раундов. Лечат явным сообщением «ничего не найдено, не повторяй» и низким потолком (лимиты цикла — в [[AI Agents]]).
2. **Decomposition теряет условие.** Sub-question «туры в Перу» потерял «до \$2000», и в ответ попали дорогие туры. Условия несут в структурированном intent, а не только в тексте.
3. **Ложные отказы grader.** Grader выбросил подходящий тур, пользователь получил «ничего нет». Выигрыш — меньше ответов по мусору. Цена — вызов на каждый запрос и ложные «нет», поэтому долю шаблонов держат на дашборде.
4. **Agentic RAG без gates.** Результаты tools не сверяют как цитаты, и выдуманный id доходит до пользователя. Нужны те же проверки id и чисел, что в одном проходе.
5. **GraphRAG для структурированного каталога.** Дорогая индексация даёт то, что SQL даёт бесплатно, а после обновлений граф устаревает. Выигрыш — глобальные вопросы. Цена — LLM по всему корпусу на каждую переиндексацию.

## In Production

Agentic-поиск по каталогу туров, запрос «треккинг в Исландии в феврале». Таких туров нет.

Tool вернул пустой список `[]`. Модель прочитала «ничего» как «я плохо сформулировала» и снова вызвала поиск почти с тем же запросом. Потом ещё раз. Потолок не задан, работает default — 40 раундов. На потолке клиент делает последний вызов без tools, и модель отвечает выдуманным туром. Симптомы: p95 задержки на пустых запросах в разы выше обычного, всплеск расхода токенов, в ответе тур, которого нет в каталоге.

```csharp
// ❌ BAD: пустой список модель читает как «переформулируй и попробуй ещё»
public async Task<string> SearchAsync(string query, string? country, int? month) =>
    JsonSerializer.Serialize(await search.SearchAsync($"{query} {country} {month}")); // "[]" — и агент ищет снова, до 40 раундов

// ✅ GOOD: пустая выдача — явный факт с инструкцией
public async Task<string> SearchAsync(string query, string? country, int? month)
{
    IReadOnlyList<CatalogHit> hits = await search.SearchAsync($"{query} {country} {month}");
    if (hits.Count == 0)
        return $"No tours match: country={country}, month={month}. Do not retry with the same filters.";
    // Компактные факты с id: ответ модели обязан ссылаться только на них
    return JsonSerializer.Serialize(hits.Select(h => new { h.TourId, h.Title, h.Country, h.Price }));
}
```

Вторая часть фикса — `MaximumIterationsPerRequest = 4`. Третья — citation gate: id из ответа сверяется со всеми id, которые вернули tools. Выдуманный id не проходит, и пользователь видит шаблон «ничего не подходит».

## Questions

> [!qard]- Когда single-pass RAG перестаёт хватать, и что выбрать: multi-hop, agentic или GraphRAG?
> Один проход ломается в трёх случаях: ответ нужен из нескольких поисков, выдача — мусор, вопрос обо всём корпусе.
> Несколько поисков с предсказуемой ценой — decomposition, план исполняет код. Диалог и разнообразные вопросы — agentic RAG, решает модель. Мусор в выдаче — grader в духе CRAG. Глобальные вопросы по неструктурированному корпусу — GraphRAG.
> Начинают с одного прохода и добавляют паттерн для типа запросов, где eval показывает выигрыш. Простые запросы routing отправляет в дешёвый путь, как в Adaptive-RAG.

> [!qard]- Чем decomposition (multi-hop) отличается от multi-query / RAG-Fusion?
> Multi-query переформулирует тот же вопрос и сливает выдачи, чтобы не промахнуться словами. Decomposition задаёт разные вопросы, потому что ответ собирается из разных фактов.
> Независимые sub-questions идут параллельно, зависимые — последовательно, затем отдельный вызов собирает ответ. IRCoT чередует поиск с шагами рассуждения.
> Риски: sub-question теряет условие пользователя, план разрастается. Нужны потолки на sub-questions и hops, условия — в структурированном intent.

> [!qard]- Что такое agentic RAG, и как удержать его стоимость и задержку?
> Поиск становится tool в agent loop: модель сама пишет запрос, читает результат и решает, искать ли снова. Follow-up и multi-hop обрабатываются без отдельных стадий.
> Цена — несколько вызовов LLM и непредсказуемая задержка. Её держат потолком раундов (`MaximumIterationsPerRequest`, по умолчанию 40 — ставят меньше), отсевом повторных tool calls, явным сообщением на пустую выдачу и routing простых запросов в один проход.
> Gates не отменяются: id в ответе сверяют со всем, что вернули tools.

> [!qard]- Self-RAG и CRAG: в чём идея и как применить её с API-моделью без дообучения?
> Оба оценивают найденное прежде, чем ответ уйдёт пользователю; Self-RAG ещё и проверяет свой ответ. Self-RAG обучает генератор писать reflection tokens: искать ли, релевантен ли passage, подкреплён ли ответ, полезен ли он. CRAG ставит отдельный evaluator: Correct — очистить документы, Incorrect — выбросить и искать в web, Ambiguous — объединить оба пути.
> Дообучить API-модель нельзя, поэтому переносят идею: grader (reranker score или дешёвый yes/no) отсеивает hits, пусто — одна попытка шире, снова пусто — шаблон без генерации.
> Цена — вызов на критическом пути и ложные отказы; долю шаблонов отслеживают.

> [!qard]- Что такое GraphRAG, на какие вопросы он отвечает лучше vector RAG и сколько стоит?
> При индексации LLM извлекает сущности и связи в knowledge graph, community detection группирует их, LLM пишет summary для каждой community.
> Global search делает map-reduce по summaries и отвечает на вопросы обо всём корпусе («главные темы»), где vector top-k видит пять кусков. Local search идёт от сущностей вопроса к соседям.
> Цена — LLM по всему корпусу при индексации и пересчёт при изменениях. В структурированных данных связи уже в SQL, и join дешевле графа.

## Related

- [[RAG]] — hub: один проход, context assembly, citations и gates.
- [[Query Rewriting]] — multi-query, RAG-Fusion, агент как переписчик.
- [[AI Agents]] — agent loop, tool calling, routing.
- [[Agent Patterns]] — ReAct, plan-and-execute.
- [[Model Routing]] — дешёвый путь для простых запросов.
- [[Reranking]] — score для grader.
- [[Prompt Engineering]] — structured output для плана sub-questions.
- [[LLM Observability]] — trace agentic-поиска.
- [[LLM Evaluation]], [[Retrieval Metrics]] — как доказать, что паттерн окупился.
- [[Agent Frameworks]] — готовые RAG-workflows.

## References

- Jeong et al., 2024 — Adaptive-RAG: Learning to Adapt Retrieval-Augmented Large Language Models through Question Complexity: https://arxiv.org/abs/2403.14403
- Anthropic — Building effective agents: https://www.anthropic.com/engineering/building-effective-agents
- Trivedi et al., 2022 — Interleaving Retrieval with Chain-of-Thought Reasoning for Knowledge-Intensive Multi-Step Questions (IRCoT): https://arxiv.org/abs/2212.10509
- Singh et al., 2025 — Agentic Retrieval-Augmented Generation: A Survey on Agentic RAG: https://arxiv.org/abs/2501.09136
- Asai et al., 2023 — Self-RAG: Learning to Retrieve, Generate, and Critique through Self-Reflection: https://arxiv.org/abs/2310.11511
- Yan et al., 2024 — Corrective Retrieval Augmented Generation: https://arxiv.org/abs/2401.15884
- Edge et al., 2024 — From Local to Global: A Graph RAG Approach to Query-Focused Summarization: https://arxiv.org/abs/2404.16130
- GraphRAG docs — Default dataflow: https://microsoft.github.io/graphrag/index/default\_dataflow/
- GraphRAG docs — Global search: https://microsoft.github.io/graphrag/query/global\_search/
- GraphRAG docs — Local search: https://microsoft.github.io/graphrag/query/local\_search/
- GraphRAG docs — Getting started: https://microsoft.github.io/graphrag/get\_started/
- Microsoft Learn — GetResponseAsync<T>: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatclientstructuredoutputextensions.getresponseasync
- Microsoft Learn — ChatResponse<T>.TryGetResult: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatresponse-1.trygetresult
- Microsoft Learn — AIFunctionFactory.Create: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.aifunctionfactory.create
- Microsoft Learn — UseFunctionInvocation: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.functioninvokingchatclientbuilderextensions.usefunctioninvocation
- Microsoft Learn — FunctionInvokingChatClient.MaximumIterationsPerRequest: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.functioninvokingchatclient.maximumiterationsperrequest
- Microsoft Learn — ChatOptions.Tools: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.chatoptions.tools
- dotnet/extensions — FunctionInvokingChatClient source: https://github.com/dotnet/extensions/blob/main/src/Libraries/Microsoft.Extensions.AI/ChatCompletion/FunctionInvokingChatClient.cs
