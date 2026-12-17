# Known Myths

Plausible claims that are wrong. The researcher, the fact-checker, and the reviewer check against this
list; a note must never repeat one. The fact-checker still confirms the correct version against a
primary source every time it is used. Add a myth whenever a run or the author catches a new one.

| Myth | What is actually true |
|---|---|
| `ValueTask` lives on the stack. | `ValueTask` is a `struct`. A struct lives where its container lives: a local can stay on the stack, but a field of a class (or of an async state machine boxed to the heap) is on the heap. |
| `Thread.Abort` stops a thread. | On .NET Core and .NET 5+ `Thread.Abort` throws `PlatformNotSupportedException`. Use cooperative cancellation (`CancellationToken`). |
| Thread pool starvation means too many context switches. | Starvation means pool threads are blocked (for example sync over async: `.Result`, `.Wait()`), so queued work waits while the pool adds new threads only gradually. |
| `lock` with `await` releases the lock on the wrong thread. | `await` inside a `lock` block does not compile (error CS1996). Use `SemaphoreSlim.WaitAsync()` for async code. |
| 1000 `Task.Run` calls create 1000 threads. | `Task.Run` queues work items to the thread pool. The pool grows its thread count gradually; the extra work waits in the queue. |
| Static data lives "per application domain" in .NET. | .NET Core and .NET 5+ support only one application domain per process; creating more is not supported. |
| `UseCors` goes after authentication. | The documented middleware order puts `UseCors` before `UseAuthentication` and `UseAuthorization`. |
| `ConfigureAwait(false)` is never needed in ASP.NET Core. | ASP.NET Core app code has no `SynchronizationContext`, but general-purpose library code still uses `ConfigureAwait(false)` because it can run under one. |
| `async` runs the method on another thread. | `async` does not create a thread. The method runs synchronously until the first `await` of an incomplete task. |
| Converting a lambda to a local function fixes CS1628 (capturing a `ref`/`out`/`in` parameter). | The C# spec forbids capturing these parameters in local functions too, and the Roslyn CS1628 message names "lambda expression, query expression, or local function". Copy the value into a local first. |
| Interface members with a default implementation (DIM) are `private` by default. (The Learn `interface` keyword page says so.) | All interface members are `public` by default, with or without a body: the C# 8 DIM spec says "The default access level for all interface members is `public`", and the Learn accessibility-levels table lists `public` as the interface member default. `private` is allowed only on a member with a body. |
| An `HttpClient` timeout throws `TaskCanceledException`. | Learn documents `OperationCanceledException` (on .NET 5+ with an inner `TimeoutException`); `TaskCanceledException` derives from it, but name the documented type and filter on the inner exception. |
| LangChain `MultiQueryRetriever` fuses results with RRF. | It returns the unique union of documents across the generated queries; RAG-Fusion is the variant that uses Reciprocal Rank Fusion. |
| HyDE encodes a single hypothetical document. | The HyDE paper body (Sec. 3, Eq. 6–8) averages the embeddings of N sampled hypothetical documents and can add the query as the (N+1)-th term; the abstract omits this. N and which variant the experiments use are not stated (checked 2026-12-07 via ar5iv). |
| OpenAI prompt cache keeps entries 5–10 minutes on every model. | As of 2026-12: pre-GPT-5.6 models have `in_memory` (~5–10 min, up to 1 h) and `24h` retention options; GPT-5.6+ keeps entries ≥30 min by default (writes 1.25×) or 12 h (Responses only, writes 2.5×). Always date vendor cache numbers. |
| `Temperature = 0` makes Claude 4.7+ deterministic. | Anthropic does not support `temperature`/`top_p`/`top_k` on Claude 4.7 and later (the Haiku 5.5 migration guide says to omit them); per Anthropic docs, non-default values on 4.7+ return 400, and gateways may silently drop them. |
| `ChatResponse<T>.Result` throws `JsonException` (or another named type) on bad JSON. | The docs say it throws but do not name the type; use `TryGetResult(out T?)` for a non-throwing path. |
| M.E.AI tool approval uses `FunctionApprovalRequestContent` / `FunctionApprovalResponseContent`. | Current Microsoft.Extensions.AI names are `ToolApprovalRequestContent` / `ToolApprovalResponseContent`, plus `ApprovalRequiredAIFunction` (which only marks a function; the caller enforces approval). |
| MCP's HTTP+SSE transport is still a supported current transport. | The 2026-07-28 spec marks HTTP+SSE (2024-11-05) as **Deprecated** since 2025-03-26 (SEP-2596): new implementations SHOULD NOT adopt it, existing ones SHOULD migrate to Streamable HTTP (streamable-http page + deprecated.md, checked 2026-12-07). Current standard transports: stdio and Streamable HTTP. |
| Anthropic `tool_choice: any` / `tool` always works. | On some current models these return 400; Anthropic docs steer to `auto` + `strict`. |
| The Llama licence forbids using Llama outputs to train other models. | The Llama 3.x community licence instead requires a distributed model trained on Llama outputs to include "Llama" at the start of its name; read the specific version's licence. |
| Quantized LLM inference is always faster. | Hugging Face's quantization guide notes quantized inference is often not faster and can be slower; the main win is memory. |
| Ollama returns an error when the prompt exceeds the context. | Ollama's chat handler truncates by default (drops oldest messages, keeps system + latest), logging only at Debug level — evidence is in source code, not docs. |
| An active `System.Threading.Timer` cannot be collected, so it keeps its callback alive. | The `Timer` API docs: "The fact that a Timer is still active does not prevent it from being collected." Keep a reference (for example, a field of a singleton) for as long as the timer must run. |
