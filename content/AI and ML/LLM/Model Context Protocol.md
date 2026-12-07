---
publish: true
title: Model Context Protocol
created: 2026-12-07
modified: 2026-12-07T14:44:31.012Z
published: 2026-12-07T14:44:31.012Z
tags:
  - llm
  - ai-agents
  - mcp
summary: "Как устроен MCP изнутри: stateless JSON-RPC запросы, кто управляет tools, resources и prompts, stdio против Streamable HTTP, свой MCP-сервер на C#, OAuth для удалённых серверов и угрозы, специфичные для MCP."
status: done
---

> [!summary]
> Что такое MCP, три роли (host, client, server), три примитива, два транспорта и подключение MCP-клиента к `IChatClient` уже есть в [[AI Agents and Tool Calling]].
> Здесь — глубже: сообщения и жизненный цикл протокола, кто управляет каждым примитивом, как работают транспорты, как написать сервер на C#, как устроен OAuth у удалённого сервера и какие угрозы есть только у MCP.

## Protocol and Lifecycle

Чем MCP-сервер отличается от обычного REST API с OpenAPI-описанием, которое модель тоже может прочитать?

MCP передаёт сообщения JSON-RPC 2.0. У JSON-RPC три вида сообщений:

- **Request** — есть `id`, на него ждут ответ. В MCP `id` — строка или целое число и, в отличие от базового JSON-RPC, не может быть `null`.
- **Response** — `result` или `error` с тем же `id`. В текущей ревизии каждый `result` несёт `resultType`: `complete` или `input_required`.
- **Notification** — без `id`, ответа на неё нет.

| | Function calling провайдера | REST + OpenAPI | MCP |
|---|---|---|---|
| Кто описывает tool | ваше приложение в каждом запросе | сервис в OpenAPI-документе | сервер, ответом на `tools/list` |
| Как host узнаёт о tools | зашиты в код приложения | читает документ, адаптер пишет сам | спрашивает сервер во время работы |
| Кто выполняет | код приложения | сервис, вызов собирает host | сервер, вызов делает client |
| Переиспользование | только в этом приложении | документ общий, адаптер у каждого host свой | любой MCP host без нового кода |

Первое, что MCP добавляет поверх «OpenAPI + function calling», — discovery во время работы через `*/list`. Списки отдаются страницами: сервер возвращает `nextCursor`, клиент передаёт его как `cursor`. Ещё MCP даёт одну схему описания для всех host, уведомление `notifications/tools/list_changed` при изменении набора tools и ошибки, рассчитанные на модель (`isError`, следующий раздел).

Текущая ревизия спецификации — 2026-07-28. Она stateless: всё, что нужно для обработки запроса, лежит в самом запросе. Сервер не имеет права опираться на прошлые запросы в том же соединении — ни для версии, ни для capabilities, ни для личности клиента. Поэтому каждый запрос несёт в `_meta` версию протокола и capabilities клиента; оба поля обязательны.

```json
{ "jsonrpc": "2.0", "id": 7, "method": "tools/call",
  "params": {
    "name": "find_tours",
    "arguments": { "query": "Porto in Mai", "budgetEur": 900 },
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {} } } }
```

Узнать версии и capabilities сервера заранее можно через `server/discover` (сервер обязан его реализовать). Нет обязательного поля, неподдерживаемая версия или недостающая capability клиента — JSON-RPC error и HTTP 400; на неподдерживаемую версию сервер присылает список своих, и клиент повторяет запрос с общей.

История: ревизии до 2025-11-25 включительно начинались с handshake `initialize` → `notifications/initialized` и держали сессию на соединение; 2026-07-28 это убрала. Клиент новой ревизии со старым сервером не работает; клиент, который поддерживает обе, пробует новый запрос и откатывается на `initialize`.

Stateless — это про масштабирование. Любой экземпляр сервера за балансировщиком обработает любой запрос, sticky sessions не нужны. Состояние между запросами передаётся явным идентификатором в каждом запросе, и даже открытый stdio-процесс не считается сессией; хэндл — имя, а не право доступа: сервер проверяет авторизацию на каждом запросе.

## Server Primitives

Tools, resources и prompts — зачем три примитива, если модель всё равно умеет только вызывать tools?

Потому что они отличаются тем, кто решает, когда их использовать. Методы — по одному набору на примитив:

| Примитив | Кто решает | Методы | Пример в каталоге туров |
|---|---|---|---|
| Tools | модель (model-controlled) | `tools/list`, `tools/call` | `find_tours`, `hold_seat` |
| Resources | приложение (application-driven): host решает, что положить в контекст | `resources/list`, `resources/read`, `resources/templates/list` | `tours://catalog/{tourCode}` |
| Prompts | пользователь (user-controlled) выбирает, когда применить, например slash-командой; текст пишет сервер | `prompts/list`, `prompts/get` | `plan_trip` |

**Tools.** Описание tool — это `name`, `description`, `inputSchema` (обязательная JSON Schema, не `null`) и необязательные `outputSchema` и `annotations`. Результат — список `content`: text, image, audio, `resource_link` или встроенный resource; структурированные данные идут в `structuredContent` и дублируются JSON-текстом в `content` для совместимости. Ошибки tool бывают двух видов, и это главный вопрос на собеседовании:

- **Protocol error** — JSON-RPC `error`: неизвестный tool, запрос не по схеме `CallToolRequest`, сбой сервера.
- **Tool execution error** — обычный результат с `isError: true`: упал внешний API, дата в неверном формате, нарушено бизнес-правило.

Клиент должен (SHOULD) передать модели execution error, чтобы та исправилась; protocol error передавать необязательно, и модель может его не увидеть. Ответ на запрос выше: модель прочитает текст и повторит вызов с `May`. На проводе это обычный `result` с `"isError": true` и текстом в `content`.

**Annotations** — подсказки о поведении tool: `readOnlyHint` (по умолчанию `false`), `destructiveHint` (`true`), `idempotentHint` (`false`), `openWorldHint` (`true`). Клиент обязан считать их недоверенными, если сервер не доверенный. Они помогают host нарисовать UI подтверждения, но права не заменяют: `hold_seat` проверяет права на сервере, как бы он ни был помечен.

**Resources** адресуются URI; параметризованный ресурс описывает resource template по RFC 6570, например `tours://catalog/{tourCode}`. Несуществующий ресурс — ошибка `-32602`, а не пустой `contents`. Подписка на изменения идёт через `subscriptions/listen`: один долгий поток, в котором сервер шлёт `notifications/resources/updated` и уведомления об изменении списков.

**Запросы от сервера к клиенту.** Сервер больше не отправляет клиенту собственных JSON-RPC запросов. Если `tools/call`, `resources/read` или `prompts/get` нужен ввод, сервер отвечает `InputRequiredResult` (`resultType: "input_required"`) со списком `inputRequests`. Клиент собирает ответы и повторяет исходный запрос с новым `id`, добавив `inputResponses` и возвращённый `requestState`; сервер считает `requestState` недоверенным вводом (подписывает или шифрует его).

Так работает elicitation — запрос данных у пользователя; это активная функция. Sampling (сервер просит модель host), roots (клиент сообщает разрешённые папки) и Logging в 2026-07-28 объявлены deprecated (вместо Logging — stderr или OpenTelemetry): пока работают, удалить их могут в первой ревизии не раньше 2027-07-28.

## Transports

Один и тот же сервер нужен в IDE на ноутбуке и как общий сервис для всей команды. Что меняется между stdio и Streamable HTTP?

Семантика протокола одинакова на любом транспорте. Меняются доставка, развёртывание и безопасность. **stdio**, по шагам:

1. Клиент запускает сервер дочерним процессом.
2. Клиент пишет JSON-RPC сообщения в stdin сервера, по одному на строку; внутри сообщения переводов строки нет.
3. Сервер пишет ответы в stdout. В stdout разрешены только MCP-сообщения.
4. Логи сервер пишет в stderr, и клиент не считает stderr признаком ошибки.

Закрытие stdin — сигнал завершиться. Если процесс упал, клиент перезапускает его; незавершённые запросы потеряны, и клиент может повторить их на новом процессе — состояния соединения нет. Повтор безопасен только для идемпотентных tools: повторный `hold_seat` может забронировать место дважды. Авторизации по спецификации нет, учётные данные берутся из переменных окружения. Сервер работает с теми же правами, что и клиент.

**Streamable HTTP** — один MCP endpoint, каждый запрос или notification — отдельный POST. Сервер отвечает одним JSON-объектом или SSE-потоком только для этого запроса. SSE нужен, когда до финального ответа сервер шлёт `notifications/progress`, например из долгого tool; закрытие такого потока сервер обязан считать отменой запроса.

Каждый POST несёт заголовок `MCP-Protocol-Version`, совпадающий с версией в `_meta`; ещё обязательны `Mcp-Method` и, для `tools/call` / `resources/read` / `prompts/get`, `Mcp-Name`. `Mcp-Session-Id` и GET-поток в 2026-07-28 удалены: сервер только этой ревизии игнорирует `Mcp-Session-Id`, а на GET отвечает 405. Старый транспорт HTTP+SSE из ревизии 2024-11-05 спецификация помечает как Deprecated; новым реализациям его использовать не следует.

Безопасность HTTP. Сервер проверяет `Origin` на каждом соединении — это защита от DNS rebinding: страница в браузере перепривязывает свой домен на 127.0.0.1 и шлёт запросы локальному серверу с чужим `Origin`; неверный `Origin` получает 403. Локальный сервер слушает `127.0.0.1`, а не `0.0.0.0`. Аутентификация нужна на всех соединениях.

## MCP Server in .NET

Как выставить существующий сервис каталога туров как MCP-сервер на C#, не переписывая бизнес-логику?

Официальный C# SDK — три пакета. `ModelContextProtocol.Core` — клиент и низкоуровневый сервер с минимумом зависимостей. `ModelContextProtocol` — основной пакет с hosting и DI. `ModelContextProtocol.AspNetCore` — HTTP-серверы. SDK 2.0.0 (28.07.2026) выровнен со спецификацией 2026-07-28.

Бизнес-логика остаётся в сервисе, MCP-слой — тонкий адаптер: класс с `[McpServerToolType]`, методы с `[McpServerTool]`. `inputSchema` SDK строит из сигнатуры метода, `[Description]` становится описанием — как `AIFunctionFactory` в [[AI Agents and Tool Calling]].

```csharp
using System.ComponentModel;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using ModelContextProtocol.Server;
var builder = Host.CreateApplicationBuilder(args);
builder.Services.AddSingleton<ITourReadService, SqlTourReadService>(); // существующий сервис каталога
builder.Services.AddMcpServer()
    .WithStdioServerTransport()
    .WithToolsFromAssembly(); // найдёт классы с [McpServerToolType]
await builder.Build().RunAsync();

[McpServerToolType]
public sealed class TourCatalogMcpTools
{
    [McpServerTool(Name = "find_tours"), Description("Finds guided tours by a free-text request. Returns tour ids, titles and prices.")]
    public static async Task<string> FindToursAsync(
        ITourReadService tours, // из DI, в inputSchema не попадёт
        [Description("What the traveller wants, e.g. 'Porto in May'")] string query,
        [Description("Max price in EUR")] decimal? budgetEur = null,
        CancellationToken ct = default) // тоже не в схеме: его подставляет SDK
    {
        IReadOnlyList<TourHit> hits = await tours.FindAsync(query, budgetEur, ct);
        return string.Join('\n', hits.Select(h => $"{h.Id}: {h.Title}, {h.PriceEur} EUR"));
    }
}
```

SDK сам связывает `CancellationToken`, `IServiceProvider`, `McpServer`, `IProgress<ProgressNotificationValue>` и любой параметр, который можно получить из DI; в JSON Schema они не попадают. Класс можно зарегистрировать и явно: `.WithTools<TourCatalogMcpTools>()`. Resources и prompts устроены так же: `[McpServerResourceType]` / `[McpServerResource]` и `[McpServerPromptType]` / `[McpServerPrompt]`.

Как исключения из tool превращаются в ответы:

1. `throw new McpException("Unknown month 'Mai'. Use an English month name.")` — результат с `isError: true` и этим текстом. Модель его видит и может исправиться. Тот же эффект даёт возврат `CallToolResult` с `IsError = true`.
2. Любое другое исключение — тоже `isError: true`, но с общим сообщением, чтобы не утекли детали реализации. Модели не за что зацепиться.
3. `McpProtocolException` — JSON-RPC `error`, а не результат tool.

```csharp
// Тот же класс tools по HTTP: другой транспорт, авторизация — обычный ASP.NET Core
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddAuthentication(o =>
    {
        o.DefaultAuthenticateScheme = JwtBearerDefaults.AuthenticationScheme;      // проверяет Bearer-токен
        o.DefaultChallengeScheme = McpAuthenticationDefaults.AuthenticationScheme; // 401 с resource_metadata
    })
    .AddJwtBearer() // Authority и Audience — из конфигурации
    .AddMcp(o => o.ResourceMetadata = new() { AuthorizationServers = { "https://auth.example.com" } });
builder.Services.AddAuthorization();
builder.Services.AddMcpServer()
    .WithHttpTransport()      // Streamable HTTP, по умолчанию stateless
    .WithToolsFromAssembly(); // те же TourCatalogMcpTools
var app = builder.Build();
app.MapMcp("/mcp").RequireAuthorization(); // анонимный запрос не дойдёт до tools
app.Run();
```

`AddMcp` публикует Protected Resource Metadata и добавляет `resource_metadata` в 401 — без этого MCP-клиент не найдёт authorization server. SSE-транспорт SDK называет legacy.

## Authorization and Security

Удалённый MCP-сервер ходит в ваш API заказов от имени пользователя. Чей токен он туда отправляет?

Роли в терминах OAuth. MCP-сервер — OAuth 2.1 resource server, MCP-клиент — OAuth 2.1 client, токены выдаёт authorization server (рядом с MCP-сервером или отдельно). Авторизация в MCP необязательна; HTTP-транспорты должны (SHOULD) следовать этой схеме, а stdio — нет. Как клиент получает токен, по порядку:

1. Запрос без токена получает `401`; `resource_metadata` в `WWW-Authenticate` указывает на Protected Resource Metadata (RFC 9728), где клиент берёт `authorization_servers`.
2. Клиент читает метаданные authorization server: сначала OAuth (`/.well-known/oauth-authorization-server`), потом OpenID Connect discovery.
3. Регистрация: pre-registered, иначе Client ID Metadata Documents (`client_id` — HTTPS URL JSON-документа с метаданными клиента), иначе Dynamic Client Registration; DCR в 2026-07-28 объявлен deprecated.
4. Authorization code с PKCE `S256` (нет PKCE у authorization server — клиент останавливается); в запросах authorization и token клиент передаёт `resource` (RFC 8707) — канонический URI MCP-сервера.
5. Клиент проверяет `iss` в redirect (RFC 9207) и обменивает code на токен с `code_verifier`.
6. Каждый HTTP-запрос несёт `Authorization: Bearer`; в query string токен не передают никогда.

Сервер обязан принимать только токены, выданные для него (audience). **Token passthrough запрещён**: сервер не пересылает токен клиента в downstream API, а получает для этого API отдельный токен. Причины по спецификации: обход контролей downstream-сервиса, сломанный аудит, нарушенная граница доверия и риск при будущих изменениях.

```csharp
// ❌ BAD (тело HoldSeatAsync): входящий заголовок уходит дальше как есть
string incoming = httpContext.Request.Headers.Authorization.ToString();
request.Headers.TryAddWithoutValidation("Authorization", incoming); // ❌ токен выдан для MCP-сервера, а не для Bookings API
// ✅ GOOD (Program.cs): у клиента Bookings API свой токен
builder.Services.AddTransient<BookingsTokenHandler>(); // client credentials или token exchange — реализация опущена
builder.Services.AddHttpClient<BookingsApiClient>(c => c.BaseAddress = new Uri("https://bookings.example.com/"))
    .AddHttpMessageHandler<BookingsTokenHandler>();
// ✅ GOOD (тело HoldSeatAsync, bookings — BookingsApiClient из DI): входящий токен уже проверил middleware
SeatHold hold = await bookings.HoldSeatAsync(tourCode, date, ct);
```

Угрозы, которые есть именно у MCP:

1. **Описания чужих tools попадают в промпт.** Спецификация требует считать описания и annotations недоверенными, если сервер не доверенный, и разрешает серверу менять набор tools со временем. Подмену описаний после одобрения в сообществе называют «rug pull» — это не термин спецификации. Механика — в [[Prompt Injection]].
2. **Confused deputy в proxy-сервере.** Proxy ходит к стороннему authorization server под одним статическим `client_id`. Тот запомнил согласие пользователя в cookie, поэтому пропускает экран согласия для любого клиента, которого proxy зарегистрировал. Злоумышленник регистрирует свой `redirect_uri`, присылает жертве ссылку, и код авторизации уходит ему. Защита: proxy сам спрашивает согласие на каждый `client_id`, точно сравнивает `redirect_uri` и использует одноразовый `state`.

## Pitfalls & Trade-offs

1. **Annotations вместо прав.** Сервер помечает `hold_seat` как `readOnlyHint: true`, и host одобряет вызов автоматически. Решение: annotations — подсказки для UI; права проверяет сервер, а человек должен иметь возможность отклонить вызов — как это сделать в .NET, описано в разделе про HITL в [[AI Agents and Tool Calling]].
2. **Сторонний stdio-сервер без фиксированной версии.** Конфиг IDE запускает сервер как `npx <package>@latest`: при каждом запуске исполняется новый код с вашими правами, и описания tools могут измениться после одобрения. Решение: клиент обязан показать точную команду запуска и получить согласие; фиксировать версию, читать код, брать серверы у доверенных издателей.
3. **MCP или `AIFunction` в том же процессе.** Выигрыш MCP: один сервер для IDE, чата и агентов, discovery, готовые серверы. Цена: лишний процесс или сетевой вызов, вторая поверхность авторизации, недоверенные описания в промпте и публичный контракт, который нужно версионировать. Если host один и tools живут в том же сервисе, хватит обычных `AIFunction`.

## In Production

Типичная ошибка, не код проекта. .NET MCP-сервер по stdio подключили к IDE. Клиент показывает сервер упавшим сразу после запуска, или tools появляются, а вызовы зависают.

Причина: консольный провайдер логов пишет в стандартный вывод, а `Host.CreateApplicationBuilder` добавляет его по умолчанию. В stdio стандартный вывод — канал протокола, туда можно писать только MCP-сообщения. Строка лога, например `info: Microsoft.Hosting.Lifetime[0] Application started`, приходит клиенту вместо JSON-RPC и ломает разбор потока.

```csharp
// ❌ BAD (тело FindToursAsync): строка уходит в stdout, то есть в канал JSON-RPC
Console.WriteLine($"find_tours: searching '{query}'");
// ✅ GOOD (Program.cs): все уровни логов — в stderr, stdout остаётся протоколу
builder.Logging.AddConsole(o => o.LogToStandardErrorThreshold = LogLevel.Trace);
```

`LogToStandardErrorThreshold` задаёт минимальный уровень сообщений, которые идут в `Console.Error`; `LogLevel.Trace` отправляет туда все, так делает пример из документации SDK. `Console.WriteLine` из tools убирают совсем. До подключения к IDE сервер прогоняют через MCP Inspector: `npx @modelcontextprotocol/inspector` и после него команда запуска сервера.

## Questions

> [!qard]- Что изменила ревизия 2026-07-28, и как stateless-сервер спрашивает пользователя посреди `tools/call`?
> Убран handshake `initialize` и сессии: каждый запрос несёт версию и capabilities клиента в `_meta`, сервер не опирается на прошлые запросы, поэтому любой экземпляр за балансировщиком обработает любой запрос без sticky sessions. Неподдерживаемая версия — `UnsupportedProtocolVersionError` со списком версий.
> Сервер больше не шлёт клиенту свои запросы: он отвечает `InputRequiredResult` с `inputRequests` (например, elicitation) и `requestState`. Клиент собирает ввод и повторяет исходный запрос с новым `id`, `inputResponses` и тем же `requestState`; сервер считает `requestState` недоверенным вводом.

> [!qard]- stdio или Streamable HTTP: как выбрать транспорт, и что ломается у каждого?
> stdio — сервер как дочерний процесс у одного пользователя, секреты из окружения; типично для локальных инструментов в IDE. Ломается, если сервер пишет в stdout что-то кроме MCP-сообщений, и исполняет код с правами пользователя.
> Streamable HTTP — общий сервис: POST на один endpoint, ответ JSON или SSE на этот запрос, OAuth, stateless-масштабирование. Требует проверки `Origin`, аутентификации и привязки локального сервера к `127.0.0.1`.

> [!qard]- Как устроена авторизация удалённого MCP-сервера, и почему нельзя пробрасывать токен клиента дальше?
> MCP-сервер — OAuth 2.1 resource server. Клиент получает 401 с `resource_metadata`, находит authorization server, регистрируется (предпочтительно через Client ID Metadata Documents), проходит authorization code с PKCE `S256` и передаёт `resource` с URI сервера.
> Сервер принимает только токены со своим audience. Токен клиента выдан для MCP-сервера: переслав его в downstream, сервер обходит контроли downstream и ломает аудит. Для downstream нужен отдельный токен — client credentials или token exchange.

> [!qard]- Как написать MCP-сервер на .NET, и где в нём ошибка в tool становится результатом, а где — JSON-RPC error?
> `AddMcpServer()` → `WithStdioServerTransport()` или `WithHttpTransport()` → `WithToolsFromAssembly()`; класс с `[McpServerToolType]`, методы с `[McpServerTool]` и `[Description]`. Схема строится из сигнатуры; `CancellationToken`, `McpServer` и сервисы из DI в неё не попадают. По HTTP — `app.MapMcp("/mcp").RequireAuthorization()`.
> `McpException` даёт `isError: true` со своим текстом, другое исключение — `isError: true` с общим текстом, `McpProtocolException` — JSON-RPC error. Модели нужен первый вариант: по нему она исправит аргументы.

## Related

- [[AI Agents and Tool Calling]] — tool calling, agent loop, HITL для записи, обзор MCP и клиент на C#.
- [[Agent Frameworks in .NET]] — MCP tools внутри Agent Framework и Semantic Kernel.
- [[Prompt Injection]] — tool poisoning, injection через результаты tools, угрозы MCP-серверов подробно.
- [[LLM Security]] — OWASP LLM Top 10, Excessive Agency, least privilege.
- [[LLM Observability]] — трассировка вызовов tools.

## References

- Model Context Protocol — Specification overview: https://modelcontextprotocol.io/specification/latest
- Model Context Protocol — Versioning: https://modelcontextprotocol.io/specification/versioning
- MCP 2026-07-28 — Changelog: https://modelcontextprotocol.io/specification/2026-07-28/changelog.md
- MCP 2026-07-28 — Base protocol: https://modelcontextprotocol.io/specification/2026-07-28/basic/index.md
- MCP 2026-07-28 — Protocol versioning: https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning.md
- MCP 2026-07-28 — server/discover: https://modelcontextprotocol.io/specification/2026-07-28/server/discover.md
- MCP 2026-07-28 — Multi Round-Trip Requests: https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr.md
- MCP 2026-07-28 — Tools: https://modelcontextprotocol.io/specification/2026-07-28/server/tools
- MCP 2026-07-28 — Resources: https://modelcontextprotocol.io/specification/2026-07-28/server/resources
- MCP 2026-07-28 — Prompts: https://modelcontextprotocol.io/specification/2026-07-28/server/prompts
- MCP 2026-07-28 — Pagination: https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/pagination.md
- MCP 2026-07-28 — Elicitation: https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation.md
- MCP 2026-07-28 — Deprecated features: https://modelcontextprotocol.io/specification/2026-07-28/deprecated.md
- MCP 2026-07-28 — Transports: https://modelcontextprotocol.io/specification/2026-07-28/basic/transports
- MCP 2026-07-28 — stdio: https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio.md
- MCP 2026-07-28 — Streamable HTTP: https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http.md
- MCP 2026-07-28 — Authorization: https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization.md
- MCP 2026-07-28 — Authorization server discovery: https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/authorization-server-discovery.md
- MCP 2026-07-28 — Client registration: https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration.md
- MCP 2026-07-28 — Authorization security considerations: https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations.md
- MCP 2026-07-28 — Security best practices: https://modelcontextprotocol.io/specification/2026-07-28/basic/security\_best\_practices.md
- MCP 2026-07-28 — Schema: https://modelcontextprotocol.io/specification/2026-07-28/schema.md
- MCP C# SDK: https://github.com/modelcontextprotocol/csharp-sdk
- MCP C# SDK docs — Getting started: https://csharp.sdk.modelcontextprotocol.io/v2/concepts/getting-started.html
- MCP C# SDK docs — Tools: https://csharp.sdk.modelcontextprotocol.io/v2/concepts/tools/tools.html
- MCP C# SDK docs — Transports: https://csharp.sdk.modelcontextprotocol.io/v2/concepts/transports/transports.html
- MCP C# SDK docs — Stateless mode: https://csharp.sdk.modelcontextprotocol.io/v2/concepts/stateless/stateless.html
- MCP C# SDK source — McpServerTool.cs: https://raw.githubusercontent.com/modelcontextprotocol/csharp-sdk/main/src/ModelContextProtocol.Core/Server/McpServerTool.cs
- MCP Inspector: https://modelcontextprotocol.io/docs/tools/inspector
- Microsoft Learn — ConsoleLoggerOptions.LogToStandardErrorThreshold: https://learn.microsoft.com/en-us/dotnet/api/microsoft.extensions.logging.console.consoleloggeroptions.logtostandarderrorthreshold
- Microsoft Learn — Logging providers: https://learn.microsoft.com/en-us/dotnet/core/extensions/logging-providers
