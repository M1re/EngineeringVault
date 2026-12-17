# Topic Map

The study roadmap for a **senior / tech lead .NET backend engineer** and the queue for the note
pipeline (#21). Structure: **Section → Topic → Note** (`##` = section, `###` = topic, a folder;
every bullet is a note). There are no hub notes. A note indented under another goes deeper into one
part of it. A topic's big picture is the overview in its `index.md`, at most
100 words.

Markers: **DONE** — written, reviewed, `status: done` · **NEW** — no file yet · **STUB** — an empty `new` stub exists · **REWRITE** — a written
note exists and is rewritten by the pipeline · **MERGE** — folded into another note or into the topic
overview, the file is deleted (an `aliases` entry keeps its old URL) · **MOVE** — the file moves to another folder.

Priority: **P1** first (the core of .NET backend interviews), then **P2**, then **P3**. A marker like
"(P3)" on a single line overrides its group's priority.

Text in parentheses after a title is the scope of the note, not part of its title.

**This map is the registry of scope.** A note answers only its own scope here. When `/note` finds
an interview question that does not fit the note, it never squeezes it in and never
edits another note. It adds a line to `## Queue` (the question goes to an existing note, which
takes it the next time it is written) or to `## Proposals` (a new note). The author reviews
proposals in batches; no file is created for a proposal without the author's yes.

## Programming

### Concurrency — P1
Overview in `Concurrency/index.md`; the two hub-sized notes were rewritten and their deep parts moved into the notes below.
- **Asynchronous Execution** (why async frees threads, what `await` does step by step and where the code after it runs, the state machine in outline (`MoveNext`, the `IsCompleted` fast path, struct vs class), exceptions and `async void`) — DONE (file `Async and Await`)
  - Async State Machine (the generated code in full: states, builder, boxing and allocations) — DONE
  - Task and TaskScheduler (what a `Task` is, `Task.Run`, `WhenAll`/`WhenAny`, `TaskCompletionSource`, unobserved exceptions) — DONE
  - ValueTask (when `ValueTask` avoids an allocation and the rules for consuming it) — DONE
  - CancellationToken (cooperative cancellation, linked tokens, timeouts) — DONE
  - SynchronizationContext and ConfigureAwait (which thread runs a continuation, the UI deadlock on `.Result`, `ConfigureAwait(false)`, ExecutionContext and `AsyncLocal`) — DONE
  - Async Streams (`IAsyncEnumerable`, `await foreach`, cancellation of a stream) — DONE
  - Thread Pool Starvation (sync over async, how blocked threads starve a server) — DONE
- **Multithreading** — DONE (absorbed `Concurrency vs Parallelism`)
  - Thread Pool — DONE (file `Threads and the Thread Pool`)
  - Locks and Synchronization (`lock`/`Monitor`, `SemaphoreSlim`, `Interlocked`, `ReaderWriterLockSlim`) — DONE
  - Race Conditions — DONE
  - Deadlocks — DONE
  - Concurrent Collections — DONE
  - Parallel Programming (`Parallel`, PLINQ, `Parallel.ForEachAsync`) — DONE
  - Channels (producer / consumer, bounded channels, backpressure) — DONE
  - Memory Model and `volatile` — DONE
  - Timers (`PeriodicTimer`, `System.Threading.Timer`, timers in background services) — DONE
  - TPL Dataflow — STUB (P3)

### Runtime — P1
Overview in `Runtime/index.md`; the hubs Memory Management, CLR Execution and Performance Diagnostics were merged into their notes and deleted (aliases on the index keep the old URLs).
- Value vs Reference Types (incl. boxing) — DONE
- Stack vs Heap (where values live, stack frames, allocation cost, stack overflow, escape analysis) — DONE
- Garbage Collection (how the GC finds and frees objects: generations, mark and compact, LOH, pauses, workstation vs server GC) — DONE
- IDisposable and Finalizers (deterministic cleanup, `using`, the finalization queue, the dispose pattern) — DONE
- Span and Memory (`Span<T>`, `Memory<T>`, slicing without copies, ref struct limits) — DONE (file `Runtime/Spans.md`, title "Span and Memory")
  - System.IO.Pipelines (`PipeReader`/`PipeWriter`, `ReadOnlySequence<T>`, `IBufferWriter<T>`, back-pressure — moved out of Span and Memory) — NEW
- Object Pooling (`ArrayPool`, `ObjectPool`, `stackalloc`/`SkipLocalsInit`, reducing allocations; incl. the LOH buffer story moved out of Span and Memory and Garbage Collection) — DONE
- Memory Leaks (how managed memory leaks through events, static caches and timers, and how to find it) — DONE
- CLR and JIT (tiered compilation, ReadyToRun, Native AOT) — DONE
  - Runtime Host (host and startup before `Main`, roll-forward, framework-dependent vs self-contained, the `aspnet` image version pitfall — moved out of CLR and JIT) — NEW
- Assemblies and Loading (what an assembly is, `AssemblyLoadContext`, loading and unloading) — DONE (file `Runtime/Assemblies.md`, title "Assemblies and Loading")
  - Library Versioning (`InformationalVersion` `+<commit>`, `AssemblyVersion` policy, source vs binary breaking changes, strong naming for OSS libraries — moved out of Assemblies and Loading) — NEW
- Static Members and Type Initialization (static constructors, `beforefieldinit`, initialization order) — DONE
- Reflection (inspecting and invoking types at run time, its cost, trimming) — DONE
- Benchmarking (BenchmarkDotNet, measuring in Release) — DONE
- Profiling (dotnet-counters, dotnet-trace, dotTrace, PerfView) — DONE
- Memory Dumps (dotnet-dump, dotnet-gcdump, comparing two dumps; incl. gcdump vs dump, `finalizequeue`, dump permissions — moved out of Memory Leaks) — DONE
- GC Tuning (server GC in containers, `GCHeapHardLimit`, DATAS, config precedence, LOH settings — moved out of Garbage Collection and Memory Leaks) — DONE

### C# — P1
Overview in `CSharp/index.md`; the hubs C# Fundamentals, C# Type System and C# Language Features were merged into their notes and deleted (aliases on the index keep the old URLs).
- Variables and Built-in Types (`var`, numeric types, `decimal` vs `double`, `checked`) — DONE
- Type Conversions (implicit / explicit casts, `is` / `as`, boxing, culture-aware `Parse`) — DONE
- Strings and StringBuilder (immutability, interning, comparison, `StringBuilder`) — DONE
  - Globalization and ICU (NLS vs ICU, invariant globalization mode, culture-sensitive APIs and analyzers — moved out of Strings and StringBuilder) — NEW
  - Text Encoding (UTF-8 / UTF-16, `Encoding`, BOM, `Rune`) — NEW
- Arrays and Iterators (`yield`) — DONE
- Parameters (`ref`, `out`, `in`, `params`) — DONE
- Enums (including `[Flags]`) — DONE
- Classes and Structs (declaring reference and value types, constructors, `readonly struct`) — DONE
- Properties and Access Modifiers (properties, auto-properties, `init`, access levels) — DONE
- Const vs Readonly (compile-time vs run-time constants, the versioning pitfall) — DONE
- Inheritance and Polymorphism (`virtual`, `override`, `new`, `sealed`) — DONE
- Interfaces vs Abstract Classes (incl. default interface methods) — DONE
- Records (value equality, `with`, positional records, record structs) — DONE
- Equality and Hashing (`==` vs `Equals`, `GetHashCode`, `IEquatable<T>`) — DONE
- Exceptions (throwing and catching, `finally`, exception filters, the cost of exceptions) — DONE
- Nullable Reference Types (annotations, flow analysis, the `!` operator, enabling it in a project) — DONE
- Generics (what generics give over `object`, how the runtime shares or specializes generic code, constraints, comparing values of `T`, variance, static fields per closed type) — DONE
  - Generic Math (static abstract / static virtual members, `System.Numerics` interfaces, `IParsable` and `TryParse` binding, CS8920/CS8926/CS8928 — moved out of Interfaces vs Abstract Classes and Generics) — NEW
- Delegates and Events (incl. delegate variance — moved out of Generics) — DONE
- Extension Methods (how they bind, when an instance method wins) — DONE
- LINQ (deferred execution, `IEnumerable` vs `IQueryable`) — DONE
  - Expression Trees (building trees by hand, `ExpressionVisitor`, custom `IQueryProvider`, dynamic predicates — moved out of LINQ) — NEW
- Pattern Matching (`is`, `switch` expressions, property and list patterns) — DONE
- Lambdas and Closures (captured variables, hidden allocations) — DONE
- Collections Internals (how `List<T>`, `Dictionary<TKey,TValue>` and `HashSet<T>` work inside: growth, hashing and buckets, what operations cost, thread safety) — DONE
- Immutable Collections (`ImmutableArray`, `FrozenDictionary`) — DONE
- Source Generators (incl. partial methods and partial members C# 9/13/14, `[LoggerMessage]`, `[GeneratedRegex]`, SYSLIB1010/1032 — moved out of Classes and Structs) — DONE

### .NET Hosting — P1
- Overview in `DotNet/index.md` (the empty Application Hosting hub stub is deleted; alias keeps the URL).
  - Generic Host — DONE
  - Dependency Injection (lifetimes, captive dependencies) — DONE
  - Configuration and Options — DONE
  - Logging — DONE
  - Background Services (`IHostedService`, `BackgroundService`) — DONE
  - Health Checks (liveness vs readiness in ASP.NET Core) — DONE
  - HttpClient Factory (socket exhaustion, typed clients, resilience handlers) — DONE
  - Graceful Shutdown (host shutdown, draining requests) — DONE

### ASP.NET Core — P1
- Overview in `AspNetWebApi/index.md` (the empty Request Pipeline hub stub is deleted; alias keeps the URL).
  - Middleware Pipeline — DONE
  - Routing — DONE
  - Model Binding and Validation (incl. what the client gets after a `JsonException`: 400 in minimal APIs vs controllers — moved out of Enums) — DONE
    - JSON Serialization (System.Text.Json: records and constructor binding, name matching, `Respect*` flags, source generation — moved out of Records) — DONE
  - Filters — DONE
  - Minimal APIs vs Controllers — DONE
  - Error Handling (`ProblemDetails`) — DONE
  - Authentication — DONE
  - Authorization — DONE
  - CORS — DONE
  - Output Caching (output cache, response caching, `HybridCache` in endpoints) — DONE
  - Pagination (offset vs keyset / cursor) — DONE
  - OpenAPI — STUB (P3)

### Testing — P2
- **Testing Strategy** — STUB
  - Unit Testing — STUB
  - Integration Testing — STUB
  - Test Doubles — STUB
  - Test-Driven Development — STUB
  - Testcontainers (real databases and brokers in tests) — STUB
  - Load Testing (k6, NBomber, what to measure) — STUB
  - Contract Testing — STUB (P3)
  - Architecture Tests (NetArchTest, ArchUnitNET) — STUB (P3)
  - Mutation Testing (Stryker, why coverage lies) — STUB (P3)

### Design — P2
- **Object-Oriented Design** — STUB (folder `Paradigms`)
  - Object-Oriented Programming — STUB
  - SOLID Principles — STUB
  - Design Patterns — STUB
  - Creational Patterns (factory, builder, singleton vs DI lifetime) — STUB
  - Structural Patterns (decorator, adapter, facade) — STUB
  - Behavioral Patterns (strategy, mediator, chain of responsibility, observer, state) — STUB
  - Result Pattern (FluentResults, OneOf, ErrorOr, railway-oriented design; errors as values vs exceptions — from Exceptions) — NEW
  - Composition over Inheritance — STUB
  - Functional Programming — STUB
- **Code Quality** — STUB (folder `CleanCode`)
  - Naming — STUB
  - Code Smells — STUB
  - Refactoring — STUB

## Data Persistence — P1
- **Relational Databases** — MERGE: the empty hub stub is deleted, the overview goes to `RelationalDatabases/index.md` (folder `Data Persistence/RelationalDatabases`). Examples use SQL Server (T-SQL). The author is new to SQL: the topic starts from the basics.
  - SQL Basics (`SELECT`, `WHERE`, `ORDER BY`, `TOP` and `OFFSET … FETCH`, `NULL` and three-valued logic, logical query order) — STUB
  - Aggregation (`GROUP BY`, `HAVING`, aggregate functions, `COUNT(*)` vs `COUNT(col)`, typical mistakes) — STUB
  - Joins (`INNER`, `LEFT`, `RIGHT`, `FULL`, `CROSS`, self-join, anti-join; what happens to the rows) — STUB
  - Subqueries (`IN` vs `EXISTS`, `NOT IN` with `NULL`, correlated subqueries) — STUB
  - Window Functions and CTE (`ROW_NUMBER`, `RANK`, running totals, top-N per group, recursive CTE) — STUB
  - Data Modification (`INSERT`, `UPDATE`, `DELETE`, upsert with `MERGE`, `OUTPUT`) — STUB
  - Constraints (primary, foreign, unique keys, `CHECK`, `NOT NULL`, cascades) — STUB
  - Normalization (normal forms, when to denormalize) — STUB
  - Indexes (how clustered and nonclustered indexes are built, key lookup and covering indexes, key order in a composite index, what indexes cost) — STUB
  - Transactions and Isolation Levels (what a transaction guarantees, how isolation levels trade correctness for blocking, opening a transaction from .NET in outline) — STUB
  - Locking and MVCC (lock modes and granularity, how row versions are stored, optimistic vs pessimistic, database deadlocks) — STUB
  - Query Plans (reading a plan, sargability, selectivity and statistics, why the optimizer skips an index, parameter sniffing) — STUB
  - Schema Changes (zero-downtime migrations, expand-contract) — STUB
- **Entity Framework Core** (incl. backing-field naming conventions — moved out of Properties and Access Modifiers) — STUB (folder `Data Persistence/EFCore`)
  - Change Tracking — STUB
  - Loading Strategies and N+1 (incl. cartesian explosion, split queries) — STUB
  - Migrations — STUB
  - EF Core Performance — STUB
  - DbContext Lifetime (thread safety, pooling) — STUB
  - Concurrency Tokens (optimistic concurrency, `RowVersion`) — STUB
  - Bulk Operations (raw SQL, `ExecuteUpdate`, `ExecuteDelete`) — STUB (P2)
  - Interceptors and Query Filters (soft delete, multi-tenancy) — STUB (P2)
  - Dapper (when it beats EF Core) — STUB (P2)
- **Caching** — STUB (folder `Data Persistence/Cache`)
  - Cache Strategies (cache-aside, write-through) and Invalidation — STUB
  - Distributed Cache (Redis) — STUB
  - Cache Stampede (locking, request coalescing, early refresh) — STUB
  - Eviction Policies (LRU, LFU, TTL) — STUB
  - Hybrid Cache (multi-level cache, `HybridCache`) — STUB
  - Redis Internals (data structures, persistence RDB / AOF, Cluster, Sentinel) — STUB (P2)
- **NoSQL** — STUB (P2) (folder `Data Persistence/NoSqlDatabases`)
  - Document Databases (MongoDB, Cosmos DB, embed vs reference) — STUB
  - Partition Keys (Cosmos DB RU, hot partitions, DynamoDB) — STUB
  - Wide-Column and Graph Stores — STUB (P3)
  - SQL vs NoSQL — STUB

## Networks — P2
- **HTTP** — STUB (folder `Networks/HttpProtocol`)
  - HTTP Semantics (methods, status codes, safety and idempotency) — DONE
  - HTTP Versions (1.1, 2, 3) — STUB
  - HTTP Caching — STUB
  - TLS Handshake — STUB
- **Network Fundamentals** — STUB (folder `Networks/NetworkFundamentals`)
  - TCP vs UDP — STUB
  - DNS — STUB
  - URL to Response (what happens when you open a URL: DNS, TCP, TLS, HTTP, load balancer, app) — STUB
- **API Styles** — STUB (folder `Networks/ApiStyles`)
  - REST vs gRPC vs GraphQL — STUB
  - gRPC (protobuf, HTTP/2, streaming, deadlines) — STUB
  - API Versioning (additive changes, deprecation, backward / forward compatibility) — STUB
  - Real-Time (WebSockets, SignalR) — STUB
  - Webhooks (signing, retries, idempotent receivers) — STUB (P3)

## Architecture — P1
- **Distributed Systems** — STUB
  - CAP and Consistency Models (incl. PACELC, read-your-writes) — STUB
  - Idempotency — REWRITE (folder `Reliability`)
  - Retries, Timeouts and Circuit Breakers (Polly, `Microsoft.Extensions.Resilience`) — STUB
  - Bulkheads and Graceful Degradation (cascading failures, fallbacks, load shedding) — STUB
  - Saga (choreography vs orchestration, compensations) — STUB
  - Transactional Outbox — STUB
  - Inbox Pattern (deduplication of incoming messages) — STUB
  - Two-Phase Commit (and why microservices avoid it) — STUB (P2)
  - Distributed Locks (Redis locks and their limits, fencing tokens) — STUB (P2)
  - Leader Election and Consensus (Raft at idea level) — STUB (P3)
  - Correlation and Ordering (correlation ID, Lamport clocks) — STUB (P3)
- **Messaging** — STUB (folder `Architecture/AsyncMessaging`)
  - Queues vs Topics — STUB
  - Delivery Guarantees — STUB
  - Message Ordering (partition keys, sessions) — STUB
  - Dead Letter Queues (retry queues, backoff, poison messages) — STUB
  - Kafka (partitions, offsets, consumer groups, rebalancing, retention, compaction) — STUB
  - Kafka Delivery (acks, idempotent producer, transactions, exactly-once) — STUB (P2)
  - RabbitMQ (exchanges, ack / nack, prefetch, quorum queues) — STUB
  - Cloud Brokers (Azure Service Bus, Amazon SQS / SNS, Event Hubs) — STUB
  - MassTransit (consumers, sagas, outbox in .NET) — STUB (P2)
  - Schema Evolution (Avro / Protobuf, schema registry) — STUB (P3)
- **Architecture Styles** — STUB (folder `Architecture/ArchitectureStyles`)
  - Monolith, Modular Monolith, Microservices (incl. distributed monolith) — STUB
  - Strangler Fig (migrating a monolith step by step) — STUB
  - Clean Architecture — STUB
  - Vertical Slice Architecture — STUB (P2)
  - Hexagonal Architecture (ports and adapters, compared with Clean and Onion) — STUB (P3)
  - Domain-Driven Design — STUB
  - Bounded Contexts (context mapping, anti-corruption layer) — STUB
  - Aggregates (entities, value objects, consistency boundaries) — STUB
  - Domain Events — STUB
  - CQRS — STUB
  - Event Sourcing (event store, snapshots, event versioning) — STUB
- **System Design** — STUB (folder `Architecture/SystemDesign`)
  - Back-of-the-Envelope Estimation (QPS, storage, memory, latency numbers) — STUB
  - Scaling and Load Balancing (L4 vs L7, algorithms, SSL termination, stateless services) — STUB
  - Sharding and Replication (incl. table partitioning — moved in from the deleted PostgreSQL topic) — STUB
  - Consistent Hashing — STUB (P2)
  - Rate Limiting — STUB
  - API Gateway (YARP, service discovery, BFF) — STUB
  - Availability (nines, redundancy, single points of failure) — STUB
  - Multi-Tenancy (database / schema / row per tenant) — STUB (P2)
  - CDN — STUB (P3)
- **System Design Cases** — STUB (P2; each note under it is one worked design: requirements → estimates → HLD → LLD → trade-offs) (folder `Architecture/SystemDesignCases`)
  - URL Shortener — STUB
  - Rate Limiter Service — STUB
  - Notification System — STUB
  - News Feed — STUB
  - Chat System — STUB
  - Payment System — STUB
  - Search Platform (indexing pipeline, rebuilds, relevance) — STUB
  - Subscription Platform (hundreds of millions of users) — STUB
  - File Processing Pipeline (upload, queue, workers) — STUB
  - Job Scheduler — STUB (P3)
- **Technical Leadership** — STUB (placement to confirm) (folder `Architecture/TechLeadership`)
  - Architecture Decision Records — STUB
  - Code Review — STUB
  - Technical Debt — STUB
  - Estimation and Planning (spike, options, POC, decomposition) — STUB
  - Incident Management and Postmortems — STUB
  - Technical Proposals (RFC, design docs, C4 diagrams) — STUB (P2)
  - Stakeholder Communication (cost, risk and time language, disagreeing with a decision) — STUB (P2)
  - Mentoring and Onboarding — STUB (P2)

Behavioral interview stories (STAR) are personal and stay outside this public vault.

## Security — P2
- **Web Application Security** — STUB (folder `Security/WebSecurity`)
  - OWASP Top 10 — STUB
  - OAuth 2.0 and OpenID Connect — DONE
  - JWT — DONE
  - Password Hashing and Secrets Management — STUB
  - Service-to-Service Auth (client credentials, mTLS, managed identity) — STUB
  - RBAC vs ABAC — STUB (P3)
  - Encryption (at rest, in transit, key management) — STUB (P3)
  - Personal Data Protection (PII, GDPR basics) — STUB (P3)

## DevOps — P2
- **Containers** — STUB (folder `DevOps/Kubernetes`)
  - Docker — STUB
  - Container Images (multi-stage builds, chiseled .NET images, non-root, image scanning) — STUB
  - Kubernetes Basics — STUB
  - Kubernetes Workloads (Pod, Deployment, Service, Ingress, ConfigMap, Secret) — STUB
  - Health Probes (liveness, readiness, startup, graceful shutdown on SIGTERM) — STUB
  - Resource Limits (requests / limits, OOMKilled, CPU throttling, QoS classes) — STUB
  - Autoscaling (HPA, Cluster Autoscaler, KEDA) — STUB
  - Helm — STUB
  - Kubernetes Troubleshooting (CrashLoopBackOff, Pending, ImagePullBackOff) — STUB (P3)
- **CI/CD** — STUB (folder `DevOps/CiCd`)
  - Deployment Strategies (rolling, blue-green, canary, rollback) — STUB
  - Feature Flags — STUB
  - Database Migrations in Pipelines — STUB
  - GitOps (Argo CD, Flux) — STUB (P3)
  - Branching Strategies (trunk-based vs GitFlow) — STUB (P3)
  - Supply Chain Security (dependency scanning, SBOM, image signing) — STUB (P3)
- **Observability** — STUB (folder `DevOps/Monitoring`)
  - Logs, Metrics, Traces (OpenTelemetry) — STUB
  - Structured Logging (Serilog, fields, correlation) — STUB
  - Metrics (RED, USE, golden signals, percentiles) — STUB
  - Prometheus (pull model, PromQL, Grafana dashboards) — STUB
  - Distributed Tracing (trace, span, context propagation, `ActivitySource`) — STUB
  - Service Level Objectives (SLI, SLO, SLA, error budgets) — STUB
  - Alerting (what to alert on, noise, on-call) — STUB (P3)
- **Infrastructure as Code** — STUB (P3) (folder `DevOps/InfrastructureAsCode`)
  - Terraform (state, modules, plan / apply) — STUB
  - Bicep — STUB

## Cloud — P3
- **Cloud Fundamentals** — STUB (folder `Cloud/CloudFundamentals`)
  - Core Services (compute, storage, queues) — STUB
  - Serverless — STUB
  - Compute Options (VM vs PaaS vs containers vs serverless, cost) — STUB
  - Cloud Networking (VNet / VPC, subnets, private endpoints, NAT) — STUB
  - Managed Identity and Secrets (Key Vault, Secrets Manager, rotation) — STUB
  - Disaster Recovery (RPO, RTO, multi-region) — STUB
  - Cloud Cost Optimization — STUB

## Computer Science — P2
- **Data Structures and Algorithms** — STUB (folder `Computer Science/DataStructures`)
  - Big-O — STUB
  - Hash Tables — STUB
  - Trees and Graphs — STUB
  - Heaps (priority queues, `PriorityQueue<TElement, TPriority>`) — STUB
  - Tries — STUB (P3)
  - Sorting — STUB
  - Binary Search (incl. search on the answer) — STUB
  - LRU Cache (implementing LRU and LFU caches — a common senior coding task) — STUB
- **Algorithm Patterns** — STUB (recognizing a pattern from constraints and trigger phrases) (folder `Computer Science/AlgorithmPatterns`)
  - Two Pointers and Sliding Window — STUB
  - Prefix Sum and Hash Map Counting — STUB
  - Intervals (merge intervals) — STUB
  - Linked List Techniques (fast and slow pointers, in-place reversal) — STUB
  - Tree Traversal (DFS, BFS, backtracking) — STUB
  - Graph Algorithms (BFS, DFS, Dijkstra, topological sort, union-find) — STUB
  - Heap Patterns (top-k, two heaps, k-way merge) — STUB
  - Dynamic Programming (1D, knapsack, 2D strings and grids) — STUB
  - Greedy — STUB
  - Bit Manipulation — STUB (P3)

## AI and ML — P3

Running example for all notes: a learning project, AI search over a small catalog of guided tours
(.NET, Microsoft.Extensions.AI, pgvector). Notes stay `publish: false` until the author decides.

### LLM — folder `LLM`
- **LLM Fundamentals** (tokens, context window, temperature / top_p, max output tokens, cost,
  reasoning mode, model choice, LLM gateway) — DONE
  - Tokenization (BPE, vocabularies, counting tokens in .NET) — DONE
  - Sampling (top_k, penalties, seed, logprobs, stop sequences) — DONE
- **LLM Internals** (transformer, attention, KV cache, prefill / decode and what they mean for latency) — DONE
- **Model Adaptation** (prompting vs RAG vs fine-tuning, local / self-hosted models) — DONE
  - Fine-Tuning — DONE
  - (Quantization and Model Serving merged into Model Adaptation as sections)
- **Prompt Engineering** (prompt versioning, JSON schema, validation + retry) — DONE
  - Prompt Techniques — DONE
  - (Constrained Decoding merged into Prompt Engineering as a section)
- **AI Agents** (agent loop, human-in-the-loop writes, rule-based router) — DONE
  - Model Context Protocol — DONE
  - Context Engineering (what goes into the context window, history compaction, agent memory, the harness around the model) — DONE
  - Agent Patterns — DONE
  - Agent Frameworks — DONE
  - AI-Assisted Development (agent workflow for coding, setting tasks and edge cases, reviewing generated code) — STUB
- **LLM Operations** (caching, observability, cost, graceful degradation) — DONE
  - Semantic Caching — DONE
  - LLM Observability — DONE
  - Model Routing (cheap vs strong model, cascades, fallbacks, routing by task) — DONE
- **LLM Security** (PII, prompt injection, synthetic data) — DONE
  - Prompt Injection — DONE
  - PII Redaction — DONE

### Retrieval — folder `Retrieval`
- **Vector Search** (embeddings, pgvector / HNSW, chunking) — DONE
  - Embedding Models — DONE
  - Vector Indexes — DONE
  - Chunking — DONE
  - Ingestion Pipeline (load, parse, clean, chunk, embed, upsert; re-indexing, deletes, embedding-model versions) — DONE
- **Hybrid Search** (full-text, RRF, hard filters, zero results, dedup) — DONE
  - Full-Text Search — DONE
  - (BM25 merged into Full-Text Search as a section)
  - Rank Fusion — DONE
- **Query Understanding** (intent extraction into filters, HyDE) — DONE
  - Query Rewriting — DONE
- **Reranking** (cross-encoder, LLM listwise) — DONE
- **RAG** (RAG, code quality gates, explanations) — DONE
  - RAG Patterns (agentic and multi-hop RAG, Self-RAG, CRAG, GraphRAG) — DONE

### Recommendations — folder `Recommendations`
- **Recommender Systems** (content-based, cold start, intent parsing, digest) — DONE
  - Collaborative Filtering — DONE
  - Recommendation Pipeline — DONE
  - Diversity — DONE

### Evaluation — folder `Evaluation`
- **LLM Evaluation** (golden sets, nDCG / MRR / recall, LLM-as-judge, ablations, no-answer queries) — DONE
  - Retrieval Metrics — DONE
  - LLM-as-a-Judge — DONE
  - LLM Benchmarks (public benchmarks, MTEB, Arena, contamination, why leaderboards differ from your product) — DONE

## Pipeline order

Done: Runtime & Memory, C#, Concurrency (all but TPL Dataflow, P3).

The order below is also the author's reading order for senior interviews. Inside a topic, notes go
in their `order`; lines marked (P3) are skipped in this pass.

1. ~~Concurrency~~ — DONE.
2. ~~.NET Hosting~~ — DONE: Generic Host, Configuration and Options, Logging, Background Services,
   HttpClient Factory, Health Checks, Graceful Shutdown.
3. ~~ASP.NET Core~~ — DONE (OpenAPI left for P3), plus three notes it depends on: HTTP Semantics (Networks), JWT and
   OAuth 2.0 and OpenID Connect (Security).
4. Data Persistence: Relational Databases (SQL from the basics) → Entity Framework Core →
   Caching → NoSQL (Document Databases, SQL vs NoSQL).
5. Architecture without Technical Leadership: Distributed Systems → Messaging →
   Architecture Styles (incl. DDD) → System Design → System Design Cases last, as practice.
6. Networks: Network Fundamentals.
7. DevOps: Containers (Docker, Kubernetes) → Observability, plus Deployment Strategies (CI/CD).
8. Later, by priority: the rest of Networks, Security, Testing, Design, CI/CD, Cloud,
   Computer Science, Technical Leadership.

## Queue

Questions waiting for an existing note: `- <target note> ← <question> (from <source note>, <date>)`.

- Query Plans ← reading Key Lookup and Nested Loops in a plan; parameter sniffing, `OPTION(RECOMPILE)`, `CONVERT_IMPLICIT` warnings (from Indexes, 2026-12-16)
- Constraints ← what PK, UNIQUE and FK mean; NULL in UNIQUE (from Indexes, 2026-12-16)
- Schema Changes ← building an index on a large live table: ONLINE, RESUMABLE, locks (from Indexes, 2026-12-16)
- Constraints ← the C of ACID through keys and checks (from Transactions and Isolation Levels, 2026-12-16)
- Schema Changes ← DDL under SNAPSHOT (error 3961); Sch-S / Sch-M (from Transactions and Isolation Levels, 2026-12-16)
- Locking and MVCC ← full table-hint catalogue (HOLDLOCK and others); deadlocks; row-versioning internals and optimized locking (from Transactions and Isolation Levels, 2026-12-16)
- Locking and MVCC ← optimistic vs pessimistic: EF Core rowversion and DbUpdateConcurrencyException (from Transactions and Isolation Levels, 2026-12-16)
- Locking and MVCC ← locks taken on index keys and lock escalation (from Indexes and Transactions and Isolation Levels, 2026-12-16)
- Async State Machine ← custom builders, `SetStateMachine`, ExecutionContext in `Start`, the late-completion race, `MethodImplOptions.Async` and CS9330 (from Async and Await, 2026-12-16)
- SynchronizationContext and ConfigureAwait ← ConfigureAwait rules for libraries vs apps, `ConfigureAwaitOptions` (ForceYielding, SuppressThrowing), `Task.Yield` with a context, ExecutionContext vs SynchronizationContext, AsyncLocal (from Async and Await, 2026-12-16)
- Task and TaskScheduler ← `Task.Run` vs async I/O, `WhenAll`/`WhenAny`, `TaskCompletionSource`, `UnobservedTaskException`, `ExceptionDispatchInfo` (from Async and Await, 2026-12-16)
- Async Streams ← async iterators are always classes (from Async and Await, 2026-12-16)
- Deadlocks ← details of the sync-over-async deadlock (from Async and Await, 2026-12-16)
- Thread Pool Starvation ← starvation from sync over async in ASP.NET Core (from Async and Await, 2026-12-16)
- Locks and Synchronization ← `SemaphoreSlim.WaitAsync` instead of `lock` around `await` (from Async and Await, 2026-12-16)
- ValueTask ← when `ValueTask<T>` avoids allocating a task for a synchronously completed call (from Async and Await, 2026-12-16)
- Thread Pool ← long work on a dedicated thread instead of `Task.Run` (from Async and Await, 2026-12-16)
- Generic Math ← static abstract members and math over `T` (from Generics, 2026-12-17)
- Delegates and Events ← variance of `Func<out TResult>` and `Action<in T>` (from Generics, 2026-12-17)
- Reflection ← open and closed generic types, `MakeGenericType`, its limits under Native AOT (from Generics, 2026-12-17)

## Proposals

New notes suggested by `/note`, for the author to review in a batch:
`- <title> (<scope>) — folder <folder> (from <source note>, <date>)`.

- Special Indexes (filtered indexes, indexes on computed columns, indexed views: when a partial or computed index helps, why a parameterized query does not use a filtered index) — folder Data Persistence/RelationalDatabases (from Indexes, 2026-12-16)
- Columnstore Indexes (column storage, rowgroups and segments, deltastore, batch mode, rowstore vs columnstore) — folder Data Persistence/RelationalDatabases (from Indexes, 2026-12-16)
- Heaps (table without a clustered index: RID, forwarded records, when a heap fits, `ALTER TABLE ... REBUILD`) — folder Data Persistence/RelationalDatabases (from Indexes, 2026-12-16)
- Index Maintenance (fragmentation and page density, `REBUILD` vs `REORGANIZE`, fill factor, statistics updates) — folder Data Persistence/RelationalDatabases (from Indexes, 2026-12-16)
- EF Core Connection Resiliency (execution strategies, retrying a user transaction, a new `DbContext` per attempt) — folder Data Persistence/EFCore (from Transactions and Isolation Levels, 2026-12-16)
- Distributed Transactions (two-phase commit, MSDTC, transactions across servers and databases, support in .NET 7+) — folder Data Persistence/RelationalDatabases (from Transactions and Isolation Levels, 2026-12-16)
- Async Method Rules (allowed return types, async `Main`, `await` in catch/finally, ref locals and `Span<T>` across `await`) — folder Programming/Concurrency (from Async and Await, 2026-12-16)
- Specialized Collections (`SortedDictionary` vs `SortedList`, `LinkedList`, `Queue`, `Stack`: what each costs and when it beats `List`/`Dictionary`) — folder Programming/CSharp (from Collections Internals, 2026-12-17)
- High-Performance Collection APIs (`CollectionsMarshal.AsSpan`, `GetValueRefOrAddDefault`, `TryAdd`/`GetAlternateLookup`, avoiding copies and double lookups) — folder Programming/CSharp (from Collections Internals, 2026-12-17)
