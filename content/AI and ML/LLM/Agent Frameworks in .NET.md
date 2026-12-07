---
publish: true
title: Agent Frameworks in .NET
created: 2026-12-07
modified: 2026-12-07T14:44:30.615Z
published: 2026-12-07T14:44:30.615Z
tags:
  - llm
  - ai-engineering
  - ai-agents
summary: Что можно перехватить внутри FunctionInvokingChatClient, что добавляет Microsoft Agent Framework (агенты, сессии, workflows), где сейчас Semantic Kernel и как выбрать уровень абстракции для агента на .NET.
status: done
---

> [!summary]
> Tool calling, `AIFunction`, подключение `FunctionInvokingChatClient` и его значения по умолчанию, свой agent loop и approvals разобраны в [[AI Agents and Tool Calling]].
> Здесь следующий шаг: что можно настроить внутри `FunctionInvokingChatClient`, что Microsoft Agent Framework добавляет сверху (агенты, сессии, workflows), где сейчас Semantic Kernel и как выбрать уровень.

## Three Levels of Abstraction

Свой цикл, `FunctionInvokingChatClient` или фреймворк: где проходит граница, и что вы покупаете на каждом шаге вверх?

Все уровни стоят на одних типах Microsoft.Extensions.AI. Agent Framework передаёт сообщения как `ChatMessage`, а содержимое — как наследников `AIContent` (`FunctionCallContent`, `FunctionResultContent`). Tool, написанный один раз как `AIFunction`, агент принимает без изменений. Поэтому переход между уровнями меняет того, кто крутит цикл, а tools остаются прежними.

| Уровень | Кто крутит цикл | Где история | Что пишете сами | Что теряете |
|---|---|---|---|---|
| Свой цикл на `IChatClient` | ваш код | ваш код | лимиты, трассу, обрезку, запасной ответ | ничего: всё видно и всё ваше |
| `FunctionInvokingChatClient` | middleware | вы передаёте её в каждый вызов | настройки и перехват вызова tool | шаги и лимиты скрыты |
| `AIAgent` | агент поверх `IChatClient` | `AgentSession` | instructions, tools, middleware | ещё одна зависимость и её понятия |
| Workflow | граф executors | состояние графа и checkpoints | шаги и рёбра графа | ещё больше понятий и свой runtime |

Agent Framework анонсировали 1 октября 2025 года. В анонсе сказано, что он объединяет Semantic Kernel и AutoGen и строится на них (builds on). Оба проекта остаются на поддержке, но основные вложения идут в Agent Framework. Версия 1.0 вышла 3 апреля 2026 года: стабилизированный набор возможностей плюс отдельные preview-функции.

Версии на 2026-12-07: `Microsoft.Agents.AI`, `Microsoft.Agents.AI.Workflows` и `Microsoft.Agents.AI.OpenAI` — 1.28.0, stable. В октябре — начале ноября 2026 релизы выходили примерно раз в неделю. `Microsoft.Agents.AI.Foundry` выпускает новые версии как prerelease, и Learn ставит его с `--prerelease`.

## FunctionInvokingChatClient in Depth

Нужно запретить повтор одного и того же вызова и писать каждый вызов tool в лог, но свой цикл писать не хочется. Что можно сделать внутри `FunctionInvokingChatClient`?

`FunctionInvocationContext` — контекст одного вызова tool. В нём есть `Function` (тип `AIFunction`), `Arguments`, `Iteration` (номер обращения к модели), `FunctionCallIndex` и `FunctionCount` (номер вызова и число вызовов в этой итерации), `CallContent`, `Messages`, `Options` и флаг `Terminate`. Код внутри tool получает текущий контекст через статическое свойство `FunctionInvokingChatClient.CurrentContext`; значение проходит через `await`.

`FunctionInvoker` — делегат `Func<FunctionInvocationContext, CancellationToken, ValueTask<object?>>`. Если он задан, клиент вызывает его вместо обычного вызова функции, и вся обработка вызова переходит к нему. Здесь место для лога, allow-list, таймаута на tool и отказа на повтор. Сама функция вызывается через `AIFunction.InvokeAsync(AIFunctionArguments?, CancellationToken)`.

```csharp
// Клиент собирается на каждый ход: набор madeCalls живёт ровно один ход.
// С AllowConcurrentInvocation = true вызовы пойдут параллельно, и HashSet нужно заменить потокобезопасным набором.
static IChatClient CreateTurnClient(IChatClient inner, ILogger logger)
{
    var madeCalls = new HashSet<string>();
    return new ChatClientBuilder(inner)
        .UseFunctionInvocation(configure: c => c.FunctionInvoker = (ctx, ct) =>
        {
            logger.LogInformation("Tool {Tool}, iteration {Iteration}", ctx.Function.Name, ctx.Iteration);
            string key = ctx.Function.Name + JsonSerializer.Serialize(ctx.Arguments);
            if (!madeCalls.Add(key))
                return ValueTask.FromResult<object?>("Same call already made: use its result."); // модель получает текст, а не исключение
            return ctx.Function.InvokeAsync(ctx.Arguments, ct); // обычный вызов
        })
        .Build();
}
```

`Terminate = true` останавливает цикл жёстко. Следующий запрос к модели, который понёс бы результаты tools, не отправляется, и цикл сразу завершается. Если в итерации несколько вызовов, остальные тоже могут не выполниться. Цена: в истории может остаться вызов без результата, и Agent Framework предупреждает, что такая история может стать непригодной для следующих запусков.

Ещё две настройки:

- `TerminateOnUnknownCalls` по умолчанию `false`: на неизвестное имя tool модель получает результат «tool не найден». При `true` цикл останавливается, и вызов обрабатывает caller. Известный tool, который не `AIFunction`, останавливает цикл всегда.
- `AdditionalTools` — tools, которые клиент может выполнить, хотя их нет в `ChatOptions.Tools`. В запрос они не попадают. Они нужны, когда сервис уже заранее знает эти tools.

Чего здесь нет: дедлайна на весь ход и запасного ответа из уже найденного. Среди свойств клиента таких настроек нет. Дедлайн задаёт caller через `CancellationToken`, а запасной ответ требует своего цикла. Поэтому учебный проект оставил свой цикл: в `FunctionInvokingChatClient` шаги, лимиты и трасса скрыты (решение описано в хабе).

## Microsoft Agent Framework: Agents

Что даёт `AIAgent` сверху `IChatClient`, и где агент хранит разговор между HTTP-запросами?

`AIAgent` — базовый абстрактный класс агента. `ChatClientAgent` — единый тип агента для любого сервиса, чей SDK реализует `IChatClient`. Агента из клиента делает extension `AsAIAgent`: он принимает `instructions`, `name`, `tools` или объект `ChatClientAgentOptions`.

`RunAsync` возвращает один `AgentResponse` со свойствами `Text` и `Messages`. `RunStreamingAsync` отдаёт поток `AgentResponseUpdate`. Аргументы: вход (строка, `ChatMessage` или список сообщений), `AgentSession`, `AgentRunOptions`, `CancellationToken`.

`AgentSession` — контейнер состояния разговора между запусками. Создаёт его агент: `await agent.CreateSessionAsync()`. Раньше тип назывался `AgentThread`; его переименовали breaking PR #3430 в начале 2026 года. Разговор держит session, а не агент: два хода одного разговора получают одну и ту же session.

```csharp
AIAgent agent = chatClient.AsAIAgent(
    instructions: "You help users choose guided tours from the catalog.",
    name: "TourAssistant",
    tools: [searchTours]); // тот же AIFunction, что и без фреймворка

AgentSession session = await agent.CreateSessionAsync();
AgentResponse first = await agent.RunAsync("Тур по Италии в мае", session);

// без session агент не знает, о каком туре речь
AgentResponse second = await agent.RunAsync("А подешевле?", session);
```

Где лежит история, зависит от провайдера. В локальном режиме она хранится в session, и на каждый запуск агент отправляет нужные сообщения. Если историю ведёт сервис, session хранит только id удалённого разговора; у `ChatClientAgent` это `ChatClientAgentSession.ConversationId`.

Локальную историю хранит заменяемый `ChatHistoryProvider`; встроенный — `InMemoryChatHistoryProvider`, задаётся через `ChatClientAgentOptions.ChatHistoryProvider`. Один экземпляр provider обслуживает все сессии, поэтому состояние конкретной сессии в нём держать нельзя.

Session можно сохранить и поднять на другом инстансе. `SerializeSessionAsync` возвращает `JsonElement`, `DeserializeSessionAsync` восстанавливает из него `AgentSession`. Восстанавливать нужно агентом с той же конфигурацией и тем же провайдером.

Middleware бывает трёх видов: на запуск агента, на вызов функции и на `IChatClient`. Первые два регистрируются через `agent.AsBuilder().Use(...).Build()`. Function-calling middleware получает тот же `FunctionInvocationContext` и делегат `next` той же формы, что `FunctionInvoker`. Работает оно только с агентами на `FunctionInvokingChatClient`, например `ChatClientAgent`. Значит, всё из прошлого раздела переносится сюда.

Ещё в наборе — context providers для памяти агента и телеметрия; spans и атрибуты разобраны в [[LLM Observability]]. Tools MCP-сервера в .NET — тоже `AIFunction` и подходят любому уровню ([[Model Context Protocol]]).

Approval из хаба в агенте: запуск завершается не ответом, а `ToolApprovalRequestContent` в `response.Messages`; ответ caller'а уходит новым user-сообщением на той же session.

## Microsoft Agent Framework: Workflows

Заказ тура идёт через проверку наличия, оплату и подтверждение менеджера, который отвечает через час. Почему это не agent loop, а workflow?

Порядок шагов здесь известен заранее, и модели нечего выбирать. Ход агента — один запуск без промежуточных точек сохранения: если сервис перезапустят между оплатой и подтверждением, нигде не записано, какие шаги уже выполнены. Learn даёт то же правило: workflow — когда шаги чётко определены и нужен явный порядок выполнения.

Workflow — явный путь выполнения, который можно проверить глазами. В .NET его собирает `WorkflowBuilder`: типизированные executors соединены рёбрами (edges) с условиями. Executor — шаг графа. Им может быть код или агент через Agent Executor. Путь задаёт код, а не модель: это workflow в смысле хаба.

```mermaid
flowchart LR
    A[CheckAvailability] -->|есть места| P[TakePayment]
    A -->|мест нет| X[SuggestAlternatives]
    P --> M[ManagerApproval: RequestPort]
    M -->|approved| C[ConfirmBooking]
    M -->|rejected| R[RefundPayment]
```

Что граф даёт сверх цикла:

- **Рёбра.** `AddEdge(source, target)`, условное `AddEdge(source, target, condition: ...)`, fan-out `AddFanOutEdge(source, targets: [...], targetSelector: ...)` и fan-in `AddFanInBarrierEdge(sources: [...], target: ...)`.
- **Checkpoints.** Включаются передачей `CheckpointManager` при запуске. Checkpoint создаётся в конце каждого superstep, когда все его executors закончили работу. Он хранит состояние executors, сообщения и запросы в ожидании и общее состояние. Продолжить можно в том же запуске (`RestoreCheckpointAsync`) или в новом (`InProcessExecution.ResumeStreamingAsync`).
- **Human-in-the-loop.** Executor шлёт запрос через `RequestPort`, host видит `RequestInfoEvent` и отвечает `SendResponseAsync(...)`. Неотвеченный запрос сохраняется в checkpoint и после восстановления приходит снова. Это и есть «менеджер ответит через час».
- **Workflow как агент.** Совместимый workflow отдаётся через тот же интерфейс агента вызовом `AsAIAgent()`.

Два условия для восстановления. Граф после рестарта должен иметь ту же топологию и те же id executors. Агентам, которых пересоздают на каждый запрос или деплой, нужен стабильный `ChatClientAgentOptions.Id`. Хранилище checkpoints — граница доверия.

> [!warning] Unverified
> В .NET-примерах Learn показан только in-memory `CheckpointManager.CreateInMemory()`. Для продакшена нужен durable store; проверьте, какие реализации есть в вашей версии пакета.

Готовые multi-agent оркестрации: Sequential, Concurrent, Handoff, Group Chat и Magentic. По посту о 1.0, движок workflow стабилен, и все паттерны поддерживают streaming, checkpointing, approvals и паузу с продолжением. Сами паттерны разобраны в [[Agent Workflow Patterns]].

Trade-off. Выигрыш: состояние переживает рестарт, а граф видно целиком. Цена: ещё один runtime, новые понятия и API, который двигался между версиями. Для пайплайна из двух шагов внутри одного запроса обычный код проще.

## Semantic Kernel and Choosing a Framework

На собеседовании: в проекте уже Semantic Kernel, а Microsoft выпустила Agent Framework. Переписывать? И почему у вас вообще свой цикл?

Semantic Kernel в четырёх терминах. `Kernel` — контейнер сервисов и plugins; каждый агент SK зависит от экземпляра `Kernel`. Plugin — класс с методами, помеченными `[KernelFunction]`, который добавляют в kernel. `FunctionChoiceBehavior.Auto()` в `PromptExecutionSettings` включает автоматический вызов функций; есть ещё `Required()` и `None()`. Filters — точки перехвата: `IFunctionInvocationFilter`, `IPromptRenderFilter` и `IAutoFunctionInvocationFilter`, который может остановить автоматический вызов через `context.Terminate = true`.

Статус. `Microsoft.SemanticKernel` 1.83.0 вышел 4 декабря 2026 года, на странице NuGet нет пометки deprecated. В посте от 7 октября 2025 года команда обещала поддерживать SK v1.x в обозримом будущем и чинить критичные баги и уязвимости. Большинство новых возможностей при этом идёт в Agent Framework, а поддержка продлится минимум год после его GA. GA было в апреле 2026 года; отсюда наша оценка — поддержка минимум до апреля 2027 года.

На Learn есть официальный гайд миграции SK → Agent Framework с разделом для C#. Основные строки из него:

| Semantic Kernel | Agent Framework |
|---|---|
| `ChatCompletionAgent` с `Kernel` | `chatClient.AsAIAgent(...)` |
| `AgentThread`, созданный вручную | `await agent.CreateSessionAsync()` |
| `[KernelFunction]` + plugin + `Kernel` | tools при создании агента (`AIFunctionFactory.Create`), атрибуты не нужны |
| `InvokeAsync` / `InvokeStreamingAsync` | `RunAsync` → `AgentResponse` / `RunStreamingAsync` |
| `ChatCompletionAgent`, `OpenAIAssistantAgent`, `AzureAIAgent` | один `ChatClientAgent` |

| Ситуация | Выбор |
|---|---|
| Задачу решает обычная функция | функция, без агента |
| Один агент, мало tools, всё внутри одного запроса | свой цикл или `FunctionInvokingChatClient` |
| Разговор между инстансами, middleware, несколько провайдеров | агент Agent Framework |
| Долгий процесс, checkpoints, человек отвечает часами, несколько агентов | workflow Agent Framework |
| Рабочий код на SK | оставить; мигрировать, когда нужны новые возможности |

Совет Anthropic совпадает: начинайте с прямых вызовов LLM API, а если берёте фреймворк, понимайте код под ним.

Учебный проект использует свой цикл на `IChatClient` без фреймворка: до 6 шагов, до 4 вызовов за шаг, таймаут хода и запасной ответ из найденных туров (подробно в хабе). Фреймворк дал бы проекту sessions, которые ему не нужны, и спрятал бы лимиты, которые нужны.

## Pitfalls & Trade-offs

1. **API двигается между версиями.** `AgentThread` переименовали в `AgentSession` breaking-изменением, а осенью 2026 пакеты выходили почти еженедельно. Даже на концептуальных страницах Learn остались примеры с синхронным `SerializeSession`, которого в API нет. Решение: фиксировать версии, прятать фреймворк за своим интерфейсом и держать tools как обычные `AIFunction`.
2. **Скрытый цикл с высоким лимитом.** `FunctionInvokingChatClient` вызывает tools до лимита по умолчанию (40 итераций, см. хаб), а дедлайна на ход нет; у агента лимит зависит от того, как собран его `IChatClient`. Застрявшая модель гоняет один и тот же поиск туров по кругу, и растут счёт и задержка. Решение: снизить `MaximumIterationsPerRequest`, передать `CancellationToken` с дедлайном и отказывать на повтор в `FunctionInvoker`.
3. **Session в памяти процесса.** Разбор — в In Production. Второй вариант той же ошибки: одна session в singleton на всех пользователей, и пользователь видит чужой разговор. Решение: одна session на разговор, хранить её по conversation id.
4. **История без границ.** В локальном режиме история лежит в session и уходит в модель на каждом запуске, поэтому каждый ход дороже предыдущего. Решение: reducer в `InMemoryChatHistoryProviderOptions`, например `MessageCountingChatReducer(20)`; для истории на стороне сервиса обрезка зависит от провайдера. Пары «вызов — результат» при обрезке должны оставаться вместе; проверьте, как это делает выбранный reducer.
5. **Фреймворк или свой цикл.** Выигрыш: sessions, middleware, workflows, checkpoints и оркестрации готовы. Цена: зависимость со своим релизным циклом, менее заметные шаги и новые понятия, которые должна выучить команда.

## In Production

Типичная ошибка, не код проекта. Чат-ассистент по турам работает на двух инстансах ASP.NET Core за load balancer и держит `AgentSession` в статическом словаре. Симптом: пользователь спрашивает «а подешевле?», и агент отвечает так, будто разговор только начался. При round-robin так происходит примерно с каждым вторым продолжением, а деплой стирает все открытые разговоры.

```csharp
// ❌ BAD: сессии живут в памяти одного инстанса
public sealed class TourChatHandler(AIAgent agent)
{
    private static readonly ConcurrentDictionary<Guid, AgentSession> Sessions = new();

    public async Task<string> HandleAsync(Guid conversationId, string text, CancellationToken ct)
    {
        // второй запрос попал на другой инстанс: Sessions пуст, агент начал разговор заново
        if (!Sessions.TryGetValue(conversationId, out AgentSession? session))
            Sessions[conversationId] = session = await agent.CreateSessionAsync();
        AgentResponse response = await agent.RunAsync(text, session, cancellationToken: ct);
        return response.Text;
    }
}
```

```csharp
// ✅ GOOD (то же тело HandleAsync, в конструкторе ещё IDistributedCache cache)
string key = $"tour-chat-session:{conversationId}";
byte[]? stored = await cache.GetAsync(key, ct);
AgentSession session = stored is null
    ? await agent.CreateSessionAsync()
    : await agent.DeserializeSessionAsync(JsonSerializer.Deserialize<JsonElement>(stored), cancellationToken: ct); // любой инстанс поднимает тот же разговор
AgentResponse response = await agent.RunAsync(text, session, cancellationToken: ct);
JsonElement json = await agent.SerializeSessionAsync(session, cancellationToken: ct); // после хода сохраняем session целиком
await cache.SetAsync(key, JsonSerializer.SerializeToUtf8Bytes(json),
    new DistributedCacheEntryOptions { SlidingExpiration = TimeSpan.FromHours(2) }, ct);
return response.Text;
```

Альтернатива — история на стороне сервиса: тогда в store лежит только conversation id. В обоих вариантах действуют три правила:

1. **Это персональные данные.** Сериализованная session содержит текст разговора и может содержать PII. Храните её с контролем доступа и шифрованием at rest; правила те же, что для логов (см. [[LLM Security]]).
2. **Session привязана к пользователю.** Перед продолжением проверьте, что conversation id принадлежит текущему пользователю или tenant. Иначе чужой id в URL откроет чужой разговор.
3. **TTL и размер под контролем.** Sliding expiration убирает брошенные разговоры, а reducer из Pitfalls ограничивает размер записи.

## Questions

> [!qard]- Чем `FunctionInvokingChatClient` отличается от агента в Microsoft Agent Framework, и когда хватит первого?
> `FunctionInvokingChatClient` — middleware над `IChatClient`: выполняет tools и повторяет запрос, пока модель их зовёт. Историю ему каждый раз передаёте вы. Агент добавляет instructions, `AgentSession` с историей, сериализацию session и middleware на запуск и на вызов функции.
> Первого хватит, если всё происходит внутри одного запроса и разговор хранит ваш код. Агент нужен, когда разговор должен жить между запросами и инстансами. Tools при этом одни и те же: `AIFunction` подходит обоим.

> [!qard]- Как добавить логирование, allow-list и запрет повторов в автоматический вызов tools, не переписывая цикл?
> Задать `FunctionInvoker`: делегат получает `FunctionInvocationContext` с `Function`, `Arguments` и `Iteration` и заменяет обычный вызов. В нём можно залогировать вызов, отказать текстом или вызвать `ctx.Function.InvokeAsync`. В Agent Framework то же делает function-calling middleware.
> Чего так не получить: дедлайна на ход и запасного ответа. Дедлайн даёт `CancellationToken` у caller'а, запасной ответ — свой цикл. `Terminate = true` обрывает цикл сразу и может оставить вызов без результата в истории.

> [!qard]- Где агент хранит историю разговора, и что сломается, если вы масштабируете сервис на несколько инстансов?
> В `AgentSession`: либо сама история (локальный режим), либо id разговора на стороне сервиса. Если session лежит в памяти процесса, запрос на другом инстансе её не найдёт, и агент начнёт разговор заново; деплой стирает все разговоры.
> Решение: `SerializeSessionAsync` после хода, хранение по conversation id, `DeserializeSessionAsync` на следующем запросе. Store содержит PII, поэтому нужны шифрование, проверка владельца и TTL.

> [!qard]- Agent loop или workflow в Agent Framework: когда нужен граф с checkpoint?
> Workflow нужен, когда шаги известны заранее, процесс длиннее одного запроса или ждёт человека. Пример — бронирование с подтверждением менеджера через час.
> Граф из executors и edges сохраняет checkpoint в конце каждого superstep вместе с запросами в ожидании и продолжает работу после рестарта. Цена: больше понятий, нужен durable store, а топология и id executors должны совпадать при восстановлении. Для двух шагов внутри запроса проще обычный код.

> [!qard]- В проекте Semantic Kernel. Мигрировать на Agent Framework или нет, и почему?
> Если код работает и новых возможностей не нужно, мигрировать не срочно. Microsoft обещала поддерживать SK v1.x минимум год после GA Agent Framework и чинить критичные баги, но новые возможности идут в основном в Agent Framework.
> Мигрировать стоит, когда нужны sessions, workflows или новые функции. Есть официальный гайд: `ChatCompletionAgent` → `AsAIAgent`, `AgentThread` → `CreateSessionAsync`, `[KernelFunction]` → `AIFunction`. Цену платят за API, который ещё двигается, поэтому версии фиксируют.

## Related

- [[AI Agents and Tool Calling]] — tool calling, свой agent loop, defaults `FunctionInvokingChatClient`, approvals.
- [[Agent Workflow Patterns]] — chaining, routing, orchestrator-workers, handoff и multi-agent подробно.
- [[Model Context Protocol]] — MCP-серверы и клиенты; их tools — `AIFunction`.
- [[LLM Observability]] — spans и атрибуты OTel GenAI для запусков агента.
- [[LLM Security]] — prompt injection и PII в хранимых разговорах.
- [[LLM in Production]] — кэш, повторы и бюджеты вокруг `IChatClient`.

## References

- Microsoft Learn — Agent Framework overview: https://learn.microsoft.com/en-us/agent-framework/overview/
- Microsoft Learn — Running agents: https://learn.microsoft.com/en-us/agent-framework/concepts/agents/running-agents
- Microsoft Learn — Agent session: https://learn.microsoft.com/en-us/agent-framework/concepts/agents/conversations/session
- Microsoft Learn — Conversation storage: https://learn.microsoft.com/en-us/agent-framework/concepts/agents/conversations/storage
- Microsoft Learn — Agent middleware: https://learn.microsoft.com/en-us/agent-framework/concepts/agents/middleware/
- Microsoft Learn — Tool approval: https://learn.microsoft.com/en-us/agent-framework/agents/tools/tool-approval
- Microsoft Learn — Workflows: https://learn.microsoft.com/en-us/agent-framework/concepts/workflows/
- Microsoft Learn — Workflow edges: https://learn.microsoft.com/en-us/agent-framework/concepts/workflows/edges
- Microsoft Learn — Checkpoints: https://learn.microsoft.com/en-us/agent-framework/workflows/checkpoints
- Microsoft Learn — Human-in-the-loop: https://learn.microsoft.com/en-us/agent-framework/workflows/human-in-the-loop
- Microsoft Learn — Orchestrations: https://learn.microsoft.com/en-us/agent-framework/workflows/orchestrations/
- Microsoft Learn — Migration from Semantic Kernel: https://learn.microsoft.com/en-us/agent-framework/migration-guide/from-semantic-kernel/
- Microsoft Learn — AIAgent.SerializeSessionAsync: https://learn.microsoft.com/en-us/dotnet/api/microsoft.agents.ai.aiagent.serializesessionasync
- Microsoft Learn — FunctionInvokingChatClient: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.functioninvokingchatclient
- Microsoft Learn — FunctionInvocationContext: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.functioninvocationcontext
- Microsoft Learn — FunctionInvocationContext.Terminate: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.functioninvocationcontext.terminate
- Microsoft Learn — IChatReducer: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.ai.ichatreducer
- Microsoft Learn — Semantic Kernel function choice behaviors: https://learn.microsoft.com/en-us/semantic-kernel/concepts/ai-services/chat-completion/function-calling/function-choice-behaviors
- Microsoft Learn — Semantic Kernel filters: https://learn.microsoft.com/en-us/semantic-kernel/concepts/enterprise-readiness/filters
- Microsoft Foundry Blog — Introducing Microsoft Agent Framework (Oct 1, 2025): https://devblogs.microsoft.com/foundry/introducing-microsoft-agent-framework-the-open-source-engine-for-agentic-ai-apps/
- Agent Framework Blog — Microsoft Agent Framework version 1.0: https://devblogs.microsoft.com/agent-framework/microsoft-agent-framework-version-1-0/
- Agent Framework Blog — Semantic Kernel and Microsoft Agent Framework: https://devblogs.microsoft.com/agent-framework/semantic-kernel-and-microsoft-agent-framework/
- GitHub — microsoft/agent-framework (PR #3430, AgentThread → AgentSession): https://github.com/microsoft/agent-framework/pull/3430
- NuGet — Microsoft.Agents.AI: https://www.nuget.org/packages/Microsoft.Agents.AI
- NuGet — Microsoft.SemanticKernel: https://www.nuget.org/packages/Microsoft.SemanticKernel
- Anthropic — Building effective agents: https://www.anthropic.com/engineering/building-effective-agents
