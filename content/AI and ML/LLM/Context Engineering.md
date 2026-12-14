---
publish: true
title: Context Engineering
created: 2026-12-07
modified: 2026-12-14T16:30:47.281Z
published: 2026-12-14T16:30:47.281Z
tags:
  - llm
  - ai-engineering
  - ai-agents
  - context-engineering
summary: "Что класть в контекстное окно на каждом вызове модели: бюджеты частей, компактные результаты tools, сжатие истории, долговременная память агента и harness вокруг модели."
status: done
order: 11
prereqs:
  - "[[LLM Internals]]"
  - "[[Prompt Engineering]]"
  - "[[AI Agents]]"
---

> [!summary]
> Context engineering — решение, какие токены класть в окно на каждом вызове модели: бюджет на каждую часть, компактные результаты tools, сжатие истории, долговременная память и sub-agents. Собирает контекст код (harness), а не модель.
> От этого зависит, помнит ли агент на 40-м ходу правила, выбранный тур и бюджет пользователя.

## Context as a Budget

На 15-м ходу агент начал путать туры и забывать правила из system prompt. Модель стала хуже? Нет, модель та же. Изменилось окно: оно забито старыми результатами tools, и правила тонут среди тысяч токенов.

Context engineering — решение, какие токены попадут в окно на каждом вызове модели. Anthropic называет его естественным развитием prompt engineering: собрать и поддерживать оптимальный набор токенов на всё время работы агента. Инструкции — только одна часть окна.

В окне на шаге агента лежат system prompt, определения tools, история, результаты tools, найденные документы, записи памяти и резерв под ответ. System prompt и tools почти не меняются. Быстрее всего растут история и результаты tools.

Принцип Anthropic: наименьший набор токенов с наибольшим сигналом, который даёт нужный результат. Каждый лишний токен стоит денег и времени. Кроме того, с ростом входа модель отвечает всё менее надёжно — context rot (подробно в [[LLM Fundamentals]]).

Отсюда правило: контекст собирает код, он не «накапливается» сам. У каждой части свой бюджет, и сборка живёт в одном месте.

```mermaid
flowchart LR
    B["Код сборки: бюджет на каждую часть"]
    subgraph stable ["Почти не меняются"]
        SP[System prompt]
        T[Определения tools]
    end
    subgraph growing ["Растут быстрее всего"]
        H[История]
        TR[Результаты tools]
    end
    SP --> B
    T --> B
    H --> B
    TR --> B
    M[Записи памяти] --> B
    D[Найденные документы] --> B
    Q[Вопрос пользователя] --> B
    B --> W["Окно: статика первой, вопрос последним, резерв под ответ"]
```

```csharp
public interface IHistoryTrimmer
{
    IEnumerable<ChatMessage> TrimToBudget(IReadOnlyList<ChatMessage> history, int maxTokens);
}

public sealed class ContextBuilder(IHistoryTrimmer trimmer)
{
    public List<ChatMessage> Build(string instructions, string userMemory,
        IReadOnlyList<ChatMessage> history, string question, int historyTokens)
    {
        List<ChatMessage> messages = [new(ChatRole.System, instructions)]; // 1. статика: одинакова на каждом вызове
        messages.Add(new(ChatRole.User, $"<user_memory>{userMemory}</user_memory>")); // 2. память: короткий блок
        messages.AddRange(trimmer.TrimToBudget(history, historyTokens)); // 3. история: только то, что влезает
        messages.Add(new(ChatRole.User, question)); // 4. вопрос последним
        return messages;
    }
}
```

Статика идёт первой ради prompt cache: кэш срабатывает, только если весь префикс совпадает. Механика кэша — в [[LLM Internals]] и [[Prompt Engineering]].

System prompt тоже часть бюджета. Anthropic советует писать его «на правильной высоте», между двумя крайностями. Первая — жёсткая хрупкая логика: if-else на каждый случай. Вторая — расплывчатое «будь полезен», которое не даёт модели конкретных сигналов.

Техники удобно делить на четыре группы из блога LangChain. **Write** — сохранить вне окна (память, заметки). **Select** — подтянуть в окно только нужное. **Compress** — оставить только нужные токены. **Isolate** — разнести контекст по sub-agents. Select — это Tool Results, compress — History Compaction, write — Agent Memory, isolate — sub-agents в The Harness.

## Tool Results

`find_tours` вернул 50 туров полным JSON по 2 KB, и после трёх вызовов окно забито. Что не так с tool?

Результат tool остаётся в истории. Модель перечитывает каждое его поле на каждом следующем шаге. Tool, который возвращает всё, оплачивается много раз.

Anthropic советует возвращать из tool только сигнал. Для больших ответов — пагинация, выбор диапазона, фильтры или обрезка с разумными значениями по умолчанию. Если ответ обрезан, tool подсказывает модели, что делать дальше. Для масштаба: Claude Code по умолчанию ограничивает ответ tool 25 000 токенов.

```csharp
// ❌ BAD: 50 полных объектов с описаниями; модель читает их на каждом следующем шаге
[Description("Finds tours by a free-text request.")]
public Task<IReadOnlyList<Tour>> FindToursAsync(string query, CancellationToken ct)
    => catalog.SearchAsync(query, ct);

// ✅ GOOD: до 10 коротких строк и подсказка, где взять детали
[Description("Finds tours by a free-text request. Returns ids, titles and prices. Call describe_tour(id) for details.")]
public async Task<object> FindToursAsync(string query, CancellationToken ct)
{
    IReadOnlyList<Tour> tours = await catalog.SearchAsync(query, ct);
    return new
    {
        tours = tours.Take(10).Select(t => new { t.Id, t.Title, t.Price }),
        note = tours.Count > 10 ? $"Showing 10 of {tours.Count}. Narrow the query or add a price cap." : null
    };
}
```

Это just-in-time retrieval: агент держит лёгкие ссылки (id, путь к файлу, сохранённый запрос) и загружает данные, когда они нужны. Цена — лишние шаги и задержка. Частый компромисс — гибрид: базовое кладём заранее, детали модель берёт по id.

Второй рычаг — убирать старые результаты из истории. У Anthropic это context editing (beta на 2026-12). Очистка срабатывает, когда контекст перерос заданный порог. Она убирает самые старые результаты первыми и заменяет каждый заглушкой, которая сообщает модели, что результат удалён. Несколько последних пар вызов/результат остаются.

По умолчанию вызов tool остаётся в истории, заменяется только результат. Очистка переписывает префикс и сбрасывает prompt cache, поэтому чистят сразу много токенов, а не по одному результату.

## History Compaction

Разговор вылез за окно на 40-м ходу. Отрезать старое или пересказать?

| Стратегия | Что сохраняет | Что теряет | Цена |
|---|---|---|---|
| Sliding window (последние N) | недавние ходы дословно | всё старое целиком | без вызова LLM; сдвиг сбрасывает кэш истории |
| Summarization (compaction) | суть старых ходов | детали вне пересказа | лишний вызов LLM, сброс кэша |
| Memory / retrieval | отобранные факты между sessions | всё, что не записали | хранилище, поиск, риски записи |

Compaction — пересказ разговора, который подошёл к пределу окна. При пороге старые ходы заменяются кратким summary. Агент продолжает с этим summary и последними N сообщениями.

Summary обязан сохранить решения пользователя, id сущностей (а не только названия), открытые задачи и ограничения: бюджет, даты, состав группы. Сырые результаты tools в нём не нужны. Пересказ делают отдельным промптом, и качество пересказа проверяют eval-ом ([[LLM Evaluation]]).

В .NET сжатие истории — это `IChatReducer` с одним методом `ReduceAsync`. Он подключается как middleware в pipeline `IChatClient` через `UseChatReducer`. Готовых реализаций две, обе помечены experimental (диагностика MEAI001):

- `MessageCountingChatReducer` оставляет первый system message и N последних сообщений, а сообщения с вызовами и результатами tools выбрасывает.
- `SummarizingChatReducer` пересказывает старые сообщения, когда их больше `targetCount + threshold`. System messages он сохраняет, сообщения с вызовами и результатами tools в пересказ не берёт.

```csharp
IChatClient chatClient = new ChatClientBuilder(mainModelClient)
    // summary пишет отдельная дешёвая модель; пересказ — когда сообщений больше 20, после него остаётся 10
    .UseChatReducer(new SummarizingChatReducer(summaryModelClient, targetCount: 10, threshold: 10)
    {
        SummarizationPrompt = "Summarize the conversation. Keep chosen tour ids, decisions, open tasks and user constraints (budget, dates)."
    })
    .UseFunctionInvocation()
    .Build();
```

Важное следствие: id туров, которые были только в результатах tools, в summary не попадут. Агент должен называть выбранные id в своих ответах, иначе после пересказа они пропадут.

> [!warning] Unverified
> Документация не говорит, как `SummarizingChatReducer` режет историю на границе пары вызов/результат tool. Проверьте на своей версии пакета, что после сжатия не остаётся вызова без результата.

Провайдеры умеют сжимать сами. У Anthropic есть server-side compaction (beta на 2026-12): Claude пишет summary старых ходов на сервере. У OpenAI в Responses API есть `context_management` с `compact_threshold` и endpoint `/responses/compact`.

Цена compaction: лишний вызов LLM и необратимая потеря деталей. Кроме того, пересказ переписывает начало истории и поэтому сбрасывает prompt cache — прямое следствие правила точного префикса. Поэтому сжимают редко и по порогу, а не на каждом ходу.

## Agent Memory

Пользователь вернулся через неделю: «как в прошлый раз, только подешевле». Откуда агент знает, что было в прошлый раз?

Short-term memory — история текущей session; где её хранить между запросами, разобрано в [[Agent Frameworks]]. Long-term memory — факты вне окна, которые переживают session.

Пишется память двумя путями: tool записи, который модель вызывает сама, или фоновое извлечение фактов после session. Читает память код. Он находит записи пользователя (по ключу или через vector search) и кладёт их отдельным блоком, как `<user_memory>` в `ContextBuilder`. Блок помечен как данные, а не инструкции.

Хранить стоит устойчивые предпочтения и решения, а не пересказ диалога. Каждая запись типизирована, у неё есть источник и дата. `userId` берётся из session, а не из аргументов модели: иначе модель может записать в чужую память (то же правило — в [[AI Agents]]).

```csharp
// ❌ BAD: модель сама передаёт userId и пишет любой текст
[Description("Remembers anything about the user.")]
public Task RememberAsync(Guid userId, string anything) => store.AppendAsync(userId, anything);

// ✅ GOOD: userId из session, только известные ключи, источник и дата
public enum PreferenceKey { MaxBudgetUsd, PreferredRegion, TravelMonth }

public sealed record UserPreference(
    Guid UserId, PreferenceKey Key, string Value, string Source, DateTimeOffset CreatedAt);

public sealed class MemoryTools(UserMemoryStore store, ChatSession session, TimeProvider clock)
{
    [Description("Saves a stable user preference: budget, region or travel month.")]
    public Task RememberPreferenceAsync(PreferenceKey key, string value, CancellationToken ct) =>
        store.UpsertAsync(new UserPreference(session.UserId, key, value,
            Source: $"conversation:{session.ConversationId}", CreatedAt: clock.GetUtcNow()), ct);
}
```

В реальном коде `value` ещё проверяют и нормализуют под свой `PreferenceKey`: бюджет — число, регион — значение из справочника, месяц — номер месяца.

**Anthropic memory tool** работает на стороне клиента: Claude просит файловые операции (view, create, str\_replace и т.д.), а ваше приложение выполняет их в хранилище, которое вы контролируете. Путь `/memories` — префикс, который ваш handler отображает на реальное хранилище, например папку пользователя или ключи в базе.

**Microsoft Agent Framework** даёт базовый класс `AIContextProvider`. `ProvideAIContextAsync` загружает данные перед запуском, `StoreAIContextAsync` извлекает и сохраняет новые факты. Один экземпляр provider'а общий для всех sessions, поэтому состояние session (например, id записей памяти) хранят в `AgentSession`.

Риски долговременной памяти:

1. **Memory poisoning.** У OWASP это отдельная угроза для агентов, ASI06 «Memory & Context Poisoning». Indirect prompt injection, записанная в память, срабатывает в текущей и во всех будущих sessions пользователя. Механика — в [[Prompt Injection]].
2. **PII.** Чувствительное вырезают до записи, пользователю дают удалить свои записи ([[PII Redaction]]).
3. **Устаревшие факты.** Бюджет годичной давности — не бюджет сегодня. Записи перезаписывают, давно не читаемые удаляют.

## The Harness

Одна и та же модель в двух продуктах работает очень по-разному. Что отличается, если модель та же?

Отличается весь код вокруг модели — harness: сборка контекста, набор tools, agent loop и его лимиты, compaction, память, sub-agents и трассы. Если модель одна, разницу в качестве даёт этот код.

Пример — `HarnessAgent` в Microsoft Agent Framework (C#): поверх той же модели он по умолчанию добавляет список задач, файловую память и навыки.

**Structured note-taking.** Агент регулярно пишет заметки вне окна: план, todo, найденные факты. После compaction он перечитывает их, и план не теряется. Anthropic связывает два механизма так: compaction держит окно маленьким, а память хранит то, что должно пережить пересказ. Context editing тоже работает в паре с memory tool: Claude может сохранить результат в память до того, как его удалят из истории.

**Sub-agents как изоляция контекста.** Sub-agent решает подзадачу в своём чистом окне и может потратить там много токенов. Главному агенту он возвращает сжатый итог, часто 1000–2000 токенов. Цена: суммарно токенов больше, а неявные решения sub-agent'а в итог не попадают. Когда multi-agent окупается — в [[Agent Patterns]].

**Наблюдаемость контекста.** На каждом шаге логируйте токены по частям: system, tools, history, tool results, memory. Без этого не видно, какая часть растёт ([[LLM Observability]]).

Любое изменение harness — новый reducer, другой формат результата tool, новая память — проверяется eval-ом, как правка промпта ([[LLM Evaluation]]).

Как эти рычаги работают вместе, видно на 40 ходах одного разговора. Меняйте окно, формат результатов tools, стратегию сжатия, context editing и память и смотрите, что агент ещё видит.

```viz
scenario: harness
```

## Pitfalls & Trade-offs

1. **Summary потерял id и ограничения.** После compaction агент «помнит», что тур выбран, но не помнит какой, и называет чужой id. Решение: промпт summary с обязательными полями (ids, решения, ограничения) и eval на него.
2. **Сырые результаты tools в истории.** 50 полных описаний туров остаются в истории, и каждый следующий шаг платит за них снова. Решение: компактный результат, детали по id, очистка старых результатов.
3. **Compaction на каждом ходу.** Выигрыш: контекст всегда короткий. Цена: лишний вызов LLM и сброс prompt cache на каждом ходу. Решение: сжимать по порогу.
4. **Память как канал injection и PII.** Строка из описания тура записана как «предпочтение пользователя» и срабатывает во всех следующих sessions. Решение: только типизированные поля, источник и дата у записи, срок жизни и удаление по запросу пользователя.
5. **System prompt-свалка.** Каждый баг лечат новым правилом, промпт растёт, правила противоречат друг другу. Точечное правило чинит один случай, но удлиняет промпт и размывает остальные. Решение: держать «правильную высоту» и проверять каждое изменение eval-ом.

## In Production

Чат-агент по каталогу туров, `find_tours` возвращает полные описания. Пользователь сравнивает, уточняет, просит «подешевле». К 8-му ходу результаты tools занимают большую часть окна, стоимость и задержка хода растут с каждым ходом, а модель путает id туров из ранних результатов.

Причину показывает лог токенов по частям: `toolResults` растёт с каждым ходом, остальные части почти не меняются.

```csharp
public sealed record ContextTokenReport(int System, int Tools, int History, int ToolResults, int Memory);

public static void LogContext(ILogger logger, int turn, ContextTokenReport r) =>
    logger.LogInformation("Turn {Turn}: system={System} tools={Tools} history={History} toolResults={ToolResults} memory={Memory}",
        turn, r.System, r.Tools, r.History, r.ToolResults, r.Memory);
```

Плохая и исправленная версии `find_tours` — пара BAD/GOOD в [[#Tool Results]].

Исправление: `find_tours` возвращает id, название и цену не больше 10 туров ([[#Tool Results]]), детали отдаёт `describe_tour(id)`, а `SummarizingChatReducer` сжимает историю по порогу промптом, который требует id и ограничения ([[#History Compaction]]). После этого `toolResults` перестаёт расти, и стоимость хода держится примерно на одном уровне.

## Questions

> [!qard]- Что такое context engineering и чем оно отличается от prompt engineering?
> Context engineering — решение, какие токены попадут в окно на каждом вызове модели. Prompt engineering отвечает, как написать инструкции; инструкции — лишь одна часть окна.
> У агента окно меняется на каждом шаге: растут история и результаты tools, добавляются память и документы. Код собирает контекст по бюджетам и ищет наименьший набор токенов с наибольшим сигналом.
> Удобная группировка техник: write, select, compress, isolate.

> [!qard]- Диалог не влезает в окно: sliding window, summary или память — как выбрать и что теряет каждый?
> Sliding window почти ничего не стоит, но теряет всё старое целиком. Summary сохраняет суть, но стоит лишнего вызова, теряет детали и сбрасывает prompt cache. Память хранит отобранные факты между sessions, но требует хранилища и защиты записи.
> На практике их сочетают: последние N сообщений дословно, summary старого по порогу, устойчивые предпочтения в памяти.
> Summary обязан сохранять id, решения и ограничения. В .NET это `SummarizingChatReducer` через `UseChatReducer`; результаты tools он в пересказ не берёт.

> [!qard]- Агент тонет в результатах tools. Что вы меняете в tools и в истории?
> В tools: только сигнальные поля, лимит строк, фильтры и пагинация, подсказка при обрезке. Детали — отдельным tool по id, это just-in-time retrieval.
> В истории: убирать старые результаты по порогу. У Anthropic это делает context editing: вызов остаётся, результат становится заглушкой.
> Цена: лишние шаги агента и сброс кэша при очистке, поэтому чистят сразу много.

> [!qard]- Как устроить долговременную память агента и какие у неё риски?
> Писать устойчивые факты типизированными записями с источником и датой: через tool записи или фоновым извлечением. `userId` берётся из session, а не из аргументов модели. Читает код: находит записи пользователя и кладёт их отдельным блоком, помеченным как данные.
> Готовые варианты: Anthropic memory tool (файлы хранит ваш код) и `AIContextProvider` в Microsoft Agent Framework.
> Риски: memory poisoning (OWASP ASI06), когда injection живёт во всех будущих sessions; PII и право на удаление; устаревшие факты.

> [!qard]- Что такое harness агента и зачем sub-agents с точки зрения контекста?
> Harness — весь код вокруг модели: сборка контекста, tools, agent loop и лимиты, compaction, память, sub-agents, трассы. При одной и той же модели качество продукта отличается именно им.
> Sub-agent тратит много токенов в своём чистом окне и возвращает главному агенту сжатый итог, часто 1000–2000 токенов. Главное окно не засоряется.
> Цена: суммарно токенов больше, а неявные решения sub-agent'а теряются. Любое изменение harness проверяют eval-ом.

## Related

- [[AI Agents]] — tool calling, agent loop, лимиты и пары вызов/результат.
- [[Prompt Engineering]] — структура промпта и prompt caching.
- [[LLM Fundamentals]] — контекстное окно, переполнение, context rot.
- [[LLM Internals]] — как работает prompt cache.
- [[Prompt Techniques]] — где размещать длинные документы.
- [[Agent Frameworks]] — `AgentSession`, хранение session, `MessageCountingChatReducer`.
- [[Agent Patterns]] — когда окупаются multi-agent и sub-agents.
- [[Prompt Injection]], [[PII Redaction]] — риски записи в память.
- [[LLM Observability]], [[LLM Evaluation]] — как видеть и проверять изменения контекста.
- [[Vector Search]], [[RAG]] — поиск записей памяти и документов.

## References

- Anthropic — Effective context engineering for AI agents: https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
- Anthropic — Writing effective tools for agents: https://www.anthropic.com/engineering/writing-tools-for-agents
- Claude Docs — Context editing: https://platform.claude.com/docs/en/build-with-claude/context-editing
- Claude Docs — Compaction: https://platform.claude.com/docs/en/build-with-claude/compaction
- Claude Docs — Memory tool: https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool
- Claude Docs — Prompt caching: https://platform.claude.com/docs/en/build-with-claude/prompt-caching
- OpenAI — Compaction: https://developers.openai.com/api/docs/guides/compaction
- OpenAI — Prompt caching: https://developers.openai.com/api/docs/guides/prompt-caching
- LangChain — Context Engineering for Agents (July 2, 2025): https://www.langchain.com/blog/context-engineering-for-agents
- Chroma — Context Rot: How Increasing Input Tokens Impacts LLM Performance (July 14, 2025): https://www.trychroma.com/research/context-rot
- Microsoft Learn — IChatReducer: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.ichatreducer
- Microsoft Learn — MessageCountingChatReducer: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.messagecountingchatreducer
- Microsoft Learn — SummarizingChatReducer: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.summarizingchatreducer
- Microsoft Learn — ReducingChatClientBuilderExtensions: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.reducingchatclientbuilderextensions
- Microsoft Learn — Agent Framework context providers: https://learn.microsoft.com/en-us/agent-framework/agents/conversations/context-providers
- OWASP — ASI06 Memory & Context Poisoning: https://genai.owasp.org/agentic-applications-2026/asi06-memory-context-poisoning/
