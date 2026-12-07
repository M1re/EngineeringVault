# Topic Map

The study roadmap for a **senior / tech lead .NET backend engineer** and the queue for the note
pipeline (#21). Each **hub** note covers a whole topic, from the basics to advanced, with a short
overview of every sub-topic. Each sub-topic that needs depth gets its own **sub-note**, linked from
the hub. Hub notes live in the sub-topic folder next to their sub-notes.

Markers: **DONE** — written, reviewed, `status: done` · **NEW** — no file yet · **STUB** — an empty `new` stub exists · **REWRITE** — a written
note exists and is rewritten by the pipeline · **MERGE** — folded into the hub, the file is deleted
· **MOVE** — the file moves to another folder.

Priority: **P1** first (the core of .NET backend interviews), then **P2**, then **P3**.

## Programming

### Concurrency — P1
- **Hub: Asynchronous Execution** — DONE (file `Async and Await`)
  - Async State Machine — NEW
  - Task and TaskScheduler — NEW
  - ValueTask — NEW
  - CancellationToken — NEW
  - SynchronizationContext and ConfigureAwait — NEW
  - Async Streams (`IAsyncEnumerable`) — NEW
  - Thread Pool Starvation (sync over async) — NEW
- **Hub: Multithreading** — DONE (absorbed `Concurrency vs Parallelism`)
  - Thread Pool — DONE (file `Threads and the Thread Pool`)
  - Locks and Synchronization (`lock`/`Monitor`, `SemaphoreSlim`, `Interlocked`, `ReaderWriterLockSlim`) — STUB
  - Race Conditions — STUB
  - Deadlocks — STUB
  - Concurrent Collections — NEW
  - Parallel Programming (`Parallel`, PLINQ, `Parallel.ForEachAsync`) — NEW
  - Channels (producer / consumer) — NEW
  - Memory Model and `volatile` — NEW (advanced)

### Runtime — P1
- **Hub: Memory Management** — DONE
  - Stack vs Heap — DONE
  - Value vs Reference Types (incl. boxing) — DONE
  - Garbage Collection (generations, LOH, workstation vs server GC) — DONE
  - IDisposable and Finalizers — DONE
  - Memory Leaks — DONE
  - Span and Memory — DONE (file `Runtime/Spans.md`, title "Span and Memory")
- **Hub: CLR Execution** — DONE
  - CLR and JIT (tiered compilation, ReadyToRun, Native AOT) — DONE
  - Assemblies and Loading — DONE (file `Runtime/Assemblies.md`, title "Assemblies and Loading")
  - Reflection — DONE
  - Static Members and Type Initialization — DONE

### C# — P1
- **Hub: C# Fundamentals** — DONE (file `CSharp/CSharp Fundamentals.md`)
  - Variables and Built-in Types (`var`, numeric types, `decimal` vs `double`, `checked`) — DONE
  - Strings and StringBuilder (immutability, interning, comparison, `StringBuilder`) — DONE
  - Equality and Hashing (`==` vs `Equals`, `GetHashCode`, `IEquatable<T>`) — DONE
  - Type Conversions (implicit / explicit casts, `is` / `as`, boxing) — DONE
  - Parameters (`ref`, `out`, `in`, `params`) — DONE
  - Properties and Access Modifiers — DONE
  - Enums (including `[Flags]`) — DONE
  - Arrays and Iterators (`yield`) — DONE
  - Extension Methods — DONE
- **Hub: C# Type System** — DONE (file `CSharp/CSharp Type System.md`)
  - Classes and Structs — DONE
  - Inheritance and Polymorphism (`virtual`, `override`, `new`, `sealed`) — DONE
  - Interfaces vs Abstract Classes (incl. default interface methods) — DONE
  - Records — DONE
  - Const vs Readonly — DONE
  - Generics (constraints, variance) — DONE
  - Nullable Reference Types — DONE
- **Hub: C# Language Features** — NEW
  - Delegates and Events — STUB
  - LINQ (deferred execution, `IEnumerable` vs `IQueryable`) — STUB
  - Pattern Matching — STUB
  - Exceptions — STUB
  - Collections Internals (`List`, `Dictionary`, `HashSet`) — NEW

### .NET Hosting — P1
- **Hub: Application Hosting** — NEW (folder `DotNet`)
  - Generic Host — STUB
  - Dependency Injection (lifetimes, captive dependencies) — DONE
  - Configuration and Options — STUB
  - Logging — NEW
  - Background Services (`IHostedService`, `BackgroundService`) — NEW

### ASP.NET Core — P1
- **Hub: ASP.NET Core Request Pipeline** — NEW (folder `AspNetWebApi`)
  - Middleware Pipeline — STUB
  - Routing — NEW
  - Model Binding and Validation — STUB
  - Filters — STUB
  - Minimal APIs vs Controllers — STUB
  - Error Handling (`ProblemDetails`) — NEW
  - Authentication — STUB
  - Authorization — STUB
  - CORS — STUB

### Testing — P2
- **Hub: Testing Strategy** — NEW
  - Unit Testing — STUB
  - Integration Testing — STUB
  - Test Doubles — STUB
  - Test-Driven Development — STUB

### Design — P2
- **Hub: Object-Oriented Design** — NEW (folder `Paradigms`)
  - Object-Oriented Programming — STUB
  - SOLID Principles — STUB
  - Design Patterns — STUB
  - Functional Programming — STUB
- **Hub: Code Quality** — NEW (folder `CleanCode`)
  - Naming — STUB
  - Code Smells — STUB
  - Refactoring — STUB

## Data Persistence — P1
- **Hub: Relational Databases** — NEW
  - Indexes (B-tree, covering, composite) — NEW
  - Transactions and Isolation Levels — NEW
  - Locking and MVCC — NEW
  - Query Plans — NEW
  - Normalization — NEW
- **Hub: Entity Framework Core** — NEW
  - Change Tracking — NEW
  - Loading Strategies and N+1 — NEW
  - Migrations — NEW
  - EF Core Performance — NEW
- **Hub: Caching** — NEW
  - Cache Strategies (cache-aside, write-through) and Invalidation — NEW
  - Distributed Cache (Redis) — NEW
- **Hub: NoSQL** — NEW (P2)

## Networks — P2
- **Hub: HTTP** — NEW
  - HTTP Versions (1.1, 2, 3) — NEW
  - HTTP Caching — NEW
  - TLS Handshake — STUB
- **Hub: Network Fundamentals** — NEW
  - TCP vs UDP — NEW
  - DNS — NEW
- **Hub: API Styles** — NEW
  - REST vs gRPC vs GraphQL — NEW
  - Real-Time (WebSockets, SignalR) — NEW

## Architecture — P1
- **Hub: Distributed Systems** — NEW
  - CAP and Consistency Models — NEW
  - Idempotency — REWRITE (folder `Reliability`)
  - Retries, Timeouts and Circuit Breakers — NEW
  - Distributed Transactions (Saga, Outbox) — NEW
- **Hub: Messaging** — NEW
  - Queues vs Topics — NEW
  - Delivery Guarantees — NEW
- **Hub: Architecture Styles** — NEW
  - Monolith, Modular Monolith, Microservices — NEW
  - Clean Architecture — NEW
  - Domain-Driven Design — NEW
  - CQRS and Event Sourcing — NEW
- **Hub: System Design** — NEW
  - Scaling and Load Balancing — NEW
  - Sharding and Replication — NEW
  - Rate Limiting — NEW
- **Hub: Technical Leadership** — NEW (placement to confirm)
  - Architecture Decision Records — NEW
  - Code Review — NEW
  - Technical Debt — NEW
  - Estimation and Planning — NEW
  - Incident Management and Postmortems — NEW

## Security — P2
- **Hub: Web Application Security** — NEW
  - OWASP Top 10 — NEW
  - OAuth 2.0 and OpenID Connect — NEW
  - JWT — NEW
  - Password Hashing and Secrets Management — NEW

## DevOps — P2
- **Hub: Containers** — NEW
  - Docker — NEW
  - Kubernetes Basics — NEW
- **Hub: CI/CD** — NEW
- **Hub: Observability** — NEW
  - Logs, Metrics, Traces (OpenTelemetry) — NEW

## Cloud — P3
- **Hub: Cloud Fundamentals** — NEW
  - Core Services (compute, storage, queues) — NEW
  - Serverless — NEW

## Computer Science — P2
- **Hub: Data Structures and Algorithms** — NEW
  - Big-O — NEW
  - Hash Tables — NEW
  - Trees and Graphs — NEW
  - Sorting — NEW

## AI and ML — P3

Running example for all hubs: a learning project, AI search over a small catalog of guided tours
(.NET, Microsoft.Extensions.AI, pgvector). Notes stay `publish: false` until the author decides.

### LLM — folder `LLM`
- **Hub: LLM Fundamentals** (tokens, context window, temperature / top_p, max output tokens, cost,
  reasoning mode, model choice, LLM gateway) — DONE
  - Tokenization (BPE, vocabularies, counting tokens in .NET) — DONE
  - Sampling (top_k, penalties, seed, logprobs, stop sequences) — DONE
- **Hub: LLM Internals** (transformer, attention, KV cache, prefill / decode and what they mean for latency) — DONE
- **Hub: Model Adaptation** (prompting vs RAG vs fine-tuning, local / self-hosted models) — DONE
  - Fine-Tuning — DONE
  - (Quantization and Model Serving merged into the hub as sections)
- **Hub: Prompt Engineering** (prompt versioning, JSON schema, validation + retry) — DONE
  - Prompt Techniques — DONE
  - (Constrained Decoding merged into the hub as a section)
- **Hub: AI Agents** (agent loop, human-in-the-loop writes, rule-based router) — DONE
  - Model Context Protocol — DONE
  - Context Engineering (what goes into the context window, history compaction, agent memory, the harness around the model) — DONE
  - Agent Patterns — DONE
  - Agent Frameworks — DONE
- **Hub: LLM Operations** (caching, observability, cost, graceful degradation) — DONE
  - Semantic Caching — DONE
  - LLM Observability — DONE
  - Model Routing (cheap vs strong model, cascades, fallbacks, routing by task) — DONE
- **Hub: LLM Security** (PII, prompt injection, synthetic data) — DONE
  - Prompt Injection — DONE
  - PII Redaction — DONE

### Retrieval — folder `Retrieval`
- **Hub: Vector Search** (embeddings, pgvector / HNSW, chunking) — DONE
  - Embedding Models — DONE
  - Vector Indexes — DONE
  - Chunking — DONE
  - Ingestion Pipeline (load, parse, clean, chunk, embed, upsert; re-indexing, deletes, embedding-model versions) — DONE
- **Hub: Hybrid Search** (full-text, RRF, hard filters, zero results, dedup) — DONE
  - Full-Text Search — DONE
  - (BM25 merged into Full-Text Search as a section)
  - Rank Fusion — DONE
- **Hub: Query Understanding** (intent extraction into filters, HyDE) — DONE
  - Query Rewriting — DONE
- **Hub: Reranking** (cross-encoder, LLM listwise) — DONE
- **Hub: RAG** (RAG, code quality gates, explanations) — DONE
  - RAG Patterns (agentic and multi-hop RAG, Self-RAG, CRAG, GraphRAG) — DONE

### Recommendations — folder `Recommendations`
- **Hub: Recommender Systems** (content-based, cold start, intent parsing, digest) — DONE
  - Collaborative Filtering — DONE
  - Recommendation Pipeline — DONE
  - Diversity — DONE

### Evaluation — folder `Evaluation`
- **Hub: LLM Evaluation** (golden sets, nDCG / MRR / recall, LLM-as-judge, ablations, no-answer queries) — DONE
  - Retrieval Metrics — DONE
  - LLM-as-a-Judge — DONE
  - LLM Benchmarks (public benchmarks, MTEB, Arena, contamination, why leaderboards differ from your product) — DONE

## Pipeline order

1. Asynchronous Execution (calibration run — compare with the author's own note) — DONE
2. Multithreading — DONE
3. Memory Management — DONE
4. Runtime & Memory sub-notes, in this order (each builds on the one before):
   1. Stack vs Heap
   2. Value vs Reference Types (REWRITE: the current note is English, old format)
   3. Garbage Collection
   4. IDisposable and Finalizers
   5. Memory Leaks
   6. Span and Memory
   7. Hub: CLR Execution, then CLR and JIT, Assemblies and Loading, Reflection,
      Static Members and Type Initialization
5. C#:
   1. Hub: C# Fundamentals, then its sub-notes top to bottom
   2. Hub: C# Type System, then Inheritance and Polymorphism, Interfaces vs Abstract Classes,
      Classes and Structs, Records, Generics, Nullable Reference Types
   3. Hub: C# Language Features, then Delegates and Events, LINQ, Exceptions, Pattern Matching,
      Collections Internals
6. Application Hosting
7. ASP.NET Core Request Pipeline
8. Relational Databases, Entity Framework Core
9. Distributed Systems, Architecture Styles
10. The rest by priority
