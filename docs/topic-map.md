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
  - Async State Machine (the generated code in full: states, builder, boxing and allocations) — REWRITE
  - Task and TaskScheduler (what a `Task` is and how it ends, when `Task.Run` helps, `TaskScheduler` and limiting parallelism, `StartNew` traps, `WhenAll`/`WhenAny`, `TaskCompletionSource`, exceptions and unobserved exceptions) — REWRITE
  - ValueTask (why a synchronously completed `Task<T>` allocates, what `ValueTask<T>` holds, reusable operation objects and the pooling builder, the await-once rule, when to choose it, why it must not be cached) — REWRITE
  - CancellationToken (cooperative cancellation, `OperationCanceledException` and the `Canceled` state, callbacks, linked tokens, timeouts, request cancellation in ASP.NET Core, graceful shutdown of a background worker) — REWRITE
  - SynchronizationContext and ConfigureAwait (where the code after `await` runs in each app model, `ConfigureAwait(false)`, the UI deadlock on `.Result`, libraries vs apps, `ConfigureAwaitOptions` and `Task.Yield`, ExecutionContext and `AsyncLocal`) — REWRITE
  - Async Streams (`IAsyncEnumerable`, `await foreach`, cancellation of a stream) — REWRITE
  - Thread Pool Starvation (how blocked threads starve a server, sync over async, slow thread injection, blocking calls in ASP.NET Core, spotting it with `dotnet.thread_pool.*` metrics and stacks, real fixes vs `SetMinThreads`) — REWRITE
  - Async Method Rules (allowed return types, async `Main`, `await` in catch/finally, ref locals and `Span<T>` across `await`) — STUB
- **Multithreading** (what a thread is and what it costs, concurrency vs parallelism and Amdahl's law, why shared state breaks under threads, three ways to thread safety, choosing a thread, a `Task` or async, one `DbContext` used concurrently) — DONE (absorbed `Concurrency vs Parallelism`)
  - Thread Pool (work items, global and local queues, work stealing, how the pool adds threads and hill climbing, minimum threads, when a dedicated thread or `LongRunning` fits better) — DONE (file `Threads and the Thread Pool`)
  - Locks and Synchronization (choosing a primitive, `lock` and `System.Threading.Lock`, lock contention, `SemaphoreSlim` and locking across `await`, `Interlocked` and compare-and-swap, `ReaderWriterLockSlim`) — DONE
  - Race Conditions (what a race is, read-modify-write and `count++`, check-then-act and lazy initialization, torn reads, races in async code, how races show up and how to fix them) — DONE
  - Deadlocks (how two locks block each other, the four Coffman conditions, lock ordering and timeouts, the sync-over-async deadlock, deadlocks on reentry, finding a deadlock in a dump) — DONE
  - Concurrent Collections (how several threads share one collection without breaking it: what goes wrong with a plain `Dictionary`, how `ConcurrentDictionary` stays thread safe and why only a single call is atomic, `GetOrAdd` with a factory, handing work between threads with `ConcurrentQueue` and `BlockingCollection`) — REWRITE
  - Parallel Programming (`Parallel`, PLINQ, `Parallel.ForEachAsync`) — REWRITE
  - Channels (producer / consumer, bounded channels, backpressure) — REWRITE
  - Memory Model and `volatile` (reordering by the compiler and CPU, visibility between threads, `volatile`, `Volatile.Read`/`Write`, memory barriers) — REWRITE
  - Timers (`PeriodicTimer`, `System.Threading.Timer`, timers in background services) — REWRITE
  - TPL Dataflow (blocks, linking, bounded capacity, when Dataflow beats Channels) — STUB (P3)

### Runtime — P1
Overview in `Runtime/index.md`; the hubs Memory Management, CLR Execution and Performance Diagnostics were merged into their notes and deleted (aliases on the index keep the old URLs).
- Value vs Reference Types (copy semantics, passing arguments, boxing and hidden boxing, struct equality and `record struct`, mutable struct traps, choosing struct or class) — REWRITE
- Stack vs Heap (where values live, stack frames, allocation cost, stack overflow, escape analysis) — DONE
- Garbage Collection (how the GC finds and frees objects: generations, mark and compact, LOH, pauses, workstation vs server GC) — DONE
- IDisposable and Finalizers (unmanaged resources and the connection pool, `using`, finalizers and the finalization queue, the dispose pattern and `SuppressFinalize`, `SafeHandle`, ownership in DI, `IAsyncDisposable`, premature disposal) — REWRITE
- Span and Memory (how to work with a piece of an array, a string or a buffer without copying it: what a `Span<T>` is and why it lives only on the stack, slicing strings without allocations, ref struct restrictions, `Memory<T>` for async code and fields, who owns a buffer) — REWRITE (file `Runtime/Spans.md`, title "Span and Memory")
  - System.IO.Pipelines (`PipeReader`/`PipeWriter`, `ReadOnlySequence<T>`, `IBufferWriter<T>`, back-pressure — moved out of Span and Memory) — STUB
- Object Pooling (`ArrayPool`, `ObjectPool`, `stackalloc`/`SkipLocalsInit`, reducing allocations; incl. the LOH buffer story moved out of Span and Memory and Garbage Collection) — REWRITE
- Memory Leaks (GC roots, leaks through events, static caches and `IMemoryCache` limits, timers, leak vs high memory usage, finding the root with `dumpheap -stat` and `gcroot`, `IOptionsMonitor.OnChange` in a scoped service) — REWRITE
- CLR and JIT (tiered compilation, ReadyToRun, Native AOT) — REWRITE
  - Runtime Host (host and startup before `Main`, roll-forward, framework-dependent vs self-contained, the `aspnet` image version pitfall — moved out of CLR and JIT) — STUB
- Assemblies and Loading (what an assembly is, `AssemblyLoadContext`, loading and unloading) — REWRITE (file `Runtime/Assemblies.md`, title "Assemblies and Loading")
  - Library Versioning (`InformationalVersion` `+<commit>`, `AssemblyVersion` policy, source vs binary breaking changes, strong naming for OSS libraries — moved out of Assemblies and Loading) — STUB
- Static Members and Type Initialization (static constructors, `beforefieldinit`, initialization order) — REWRITE
- Reflection (inspecting and invoking types at run time, its cost, trimming) — REWRITE
- Benchmarking (BenchmarkDotNet, measuring in Release) — REWRITE
- Profiling (dotnet-counters, dotnet-trace, dotTrace, PerfView) — REWRITE
- Memory Dumps (dotnet-dump, dotnet-gcdump, comparing two dumps; incl. gcdump vs dump, `finalizequeue`, dump permissions — moved out of Memory Leaks) — REWRITE
- GC Tuning (server GC in containers, `GCHeapHardLimit`, DATAS, config precedence, LOH settings — moved out of Garbage Collection and Memory Leaks) — REWRITE

### C# — P1
Overview in `CSharp/index.md`; the hubs C# Fundamentals, C# Type System and C# Language Features were merged into their notes and deleted (aliases on the index keep the old URLs).
- Variables and Built-in Types (`var`, numeric types, `decimal` vs `double`, `checked`) — REWRITE
- Type Conversions (implicit / explicit casts, `is` / `as`, boxing, culture-aware `Parse`) — REWRITE
- Strings and StringBuilder (immutability, interning, comparison, `StringBuilder`) — REWRITE
  - Globalization and ICU (NLS vs ICU, invariant globalization mode, culture-sensitive APIs and analyzers — moved out of Strings and StringBuilder) — STUB
  - Text Encoding (UTF-8 / UTF-16, `Encoding`, BOM, `Rune`) — STUB
- Arrays and Iterators (`yield`) — REWRITE
- Parameters (`ref`, `out`, `in`, `params`) — REWRITE
- Enums (including `[Flags]`) — REWRITE
- Classes and Structs (declaring reference and value types, constructors, `readonly struct`) — REWRITE
- Properties and Access Modifiers (properties, auto-properties, `init`, access levels) — REWRITE
- Const vs Readonly (compile-time vs run-time constants, the versioning pitfall) — REWRITE
- Inheritance and Polymorphism (`virtual`, `override`, `new`, `sealed`) — REWRITE
- Interfaces vs Abstract Classes (incl. default interface methods) — REWRITE
- Records (value equality, `with`, positional records, record structs) — REWRITE
- Equality and Hashing (`==` vs `Equals`, the `GetHashCode` contract and why a hash must not be stored, implementing `IEquatable<T>`, equality in class hierarchies, struct keys, `IEqualityComparer<T>`, entity equality by `Id`) — REWRITE
- Exceptions (throwing and catching, stack unwinding, which exception type to throw, `throw;` vs `throw ex;`, `finally`, exception filters, the cost of exceptions and the Try-pattern, unhandled exceptions, swallowed exceptions) — REWRITE
- Nullable Reference Types (annotations, flow analysis, the `!` operator, enabling it in a project) — REWRITE
- Generics (what generics give over `object`, how the runtime shares or specializes generic code, constraints, comparing values of `T`, variance, static fields per closed type) — DONE
  - Generic Math (static abstract / static virtual members, `System.Numerics` interfaces, `IParsable` and `TryParse` binding, CS8920/CS8926/CS8928 — moved out of Interfaces vs Abstract Classes and Generics) — STUB
- Delegates and Events (how to hand a method to other code as a value so it can be called later, and how an object announces that something happened without knowing who listens: a delegate as a variable that holds a method, `Func` and `Action`, one delegate that calls several methods, what `event` adds on top of a delegate, subscribing and unsubscribing, why a forgotten unsubscribe keeps objects in memory, `async` event handlers) — REWRITE
- Extension Methods (how they bind, when an instance method wins) — REWRITE
- LINQ (deferred execution, the iterator pipeline, streaming vs non-streaming operators, multiple enumeration, `IEnumerable` vs `IQueryable`, client evaluation in EF Core, `First`/`Single`/`Any`) — REWRITE
  - Expression Trees (building trees by hand, `ExpressionVisitor`, custom `IQueryProvider`, dynamic predicates — moved out of LINQ) — STUB
- Pattern Matching (`is`, `switch` expressions, property and list patterns) — REWRITE
- Lambdas and Closures (lambda as a compiler-made method and delegate, delegate vs expression tree, closures and display classes, capture by reference, loop variable capture, hidden allocations, `static` lambdas and state-passing overloads, local functions, closure lifetime) — REWRITE
- Collections Internals (how `List<T>`, `Dictionary<TKey,TValue>` and `HashSet<T>` work inside: growth, hashing and buckets, what operations cost, thread safety) — DONE
  - Specialized Collections (`SortedDictionary` vs `SortedList`, `LinkedList`, `Queue`, `Stack`: what each costs and when it beats `List`/`Dictionary`) — STUB
  - High-Performance Collection APIs (`CollectionsMarshal.AsSpan`, `GetValueRefOrAddDefault`, `TryAdd`/`GetAlternateLookup`, avoiding copies and double lookups) — STUB
- Immutable Collections (`ImmutableArray`, `FrozenDictionary`) — REWRITE
- Source Generators (incl. partial methods and partial members C# 9/13/14, `[LoggerMessage]`, `[GeneratedRegex]`, SYSLIB1010/1032 — moved out of Classes and Structs) — REWRITE

### .NET Hosting — P1
- Overview in `DotNet/index.md` (the empty Application Hosting hub stub is deleted; alias keeps the URL).
  - Generic Host (what the host builds and starts, `IHostApplicationLifetime`, environments, host vs web application builder) — REWRITE
  - Dependency Injection (how the container builds dependencies and which lifetime to pick so a service never holds a shorter-lived one) — REWRITE
  - Configuration and Options (where a setting's value comes from, how it reaches a typed class and is validated, and which options interface sees a change without a restart) — REWRITE
  - Logging (`ILogger`, log levels and filters, structured logging and scopes, `[LoggerMessage]`) — REWRITE
  - Background Services (`IHostedService`, `BackgroundService`) — REWRITE
  - Health Checks (liveness vs readiness in ASP.NET Core) — REWRITE
  - HttpClient Factory (socket exhaustion, typed clients, resilience handlers) — REWRITE
  - Graceful Shutdown (host shutdown, draining requests) — REWRITE

### ASP.NET Core — P1
- Overview in `AspNetWebApi/index.md` (the empty Request Pipeline hub stub is deleted; alias keeps the URL).
  - Middleware Pipeline (how a request passes through the chain of middleware and back, why their order matters, short-circuiting, writing your own middleware) — REWRITE
  - Routing (how a URL is matched to an endpoint: route templates, constraints, endpoint routing) — REWRITE
  - Model Binding and Validation (incl. what the client gets after a `JsonException`: 400 in minimal APIs vs controllers — moved out of Enums) — REWRITE
    - JSON Serialization (System.Text.Json: records and constructor binding, name matching, `Respect*` flags, source generation — moved out of Records) — REWRITE
  - Filters (MVC filter types and their order, filters vs middleware) — REWRITE
  - Minimal APIs vs Controllers (when to pick which, route groups, endpoint filters) — REWRITE
  - Error Handling (`ProblemDetails`) — REWRITE
  - Authentication (how ASP.NET Core learns who the caller is: schemes and handlers, cookies vs bearer tokens, `HttpContext.User` and claims) — REWRITE
  - Authorization (what the caller may do: `[Authorize]`, roles, policies and requirements, resource-based checks) — REWRITE
  - CORS (what the browser's same-origin policy blocks, preflight requests, configuring a CORS policy) — REWRITE
  - Output Caching (output cache, response caching, `HybridCache` in endpoints) — REWRITE
  - Pagination (offset vs keyset / cursor) — REWRITE
  - OpenAPI (describing an API as an OpenAPI document and generating it in ASP.NET Core) — STUB (P3)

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
  - Result Pattern (FluentResults, OneOf, ErrorOr, railway-oriented design; errors as values vs exceptions — from Exceptions) — STUB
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
  - Indexes (how clustered and nonclustered indexes are built, key lookup and covering indexes, key order in a composite index, what indexes cost) — DONE
    - Special Indexes (filtered indexes, indexes on computed columns, indexed views: when a partial or computed index helps, why a parameterized query does not use a filtered index) — STUB
    - Columnstore Indexes (column storage, rowgroups and segments, deltastore, batch mode, rowstore vs columnstore) — STUB
    - Heaps (table without a clustered index: RID, forwarded records, when a heap fits, `ALTER TABLE ... REBUILD`) — STUB
    - Index Maintenance (fragmentation and page density, `REBUILD` vs `REORGANIZE`, fill factor, statistics updates) — STUB
  - Transactions and Isolation Levels (what a transaction guarantees, how isolation levels trade correctness for blocking, opening a transaction from .NET in outline) — DONE
    - Distributed Transactions (two-phase commit, MSDTC, transactions across servers and databases, support in .NET 7+) — STUB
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
  - EF Core Connection Resiliency (execution strategies, retrying a user transaction, a new `DbContext` per attempt) — STUB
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
  - HTTP Semantics (methods, status codes, safety and idempotency) — REWRITE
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
  - OAuth 2.0 and OpenID Connect — REWRITE
  - JWT — REWRITE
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
  reasoning mode, model choice, LLM gateway) — REWRITE
  - Tokenization (BPE, vocabularies, counting tokens in .NET) — REWRITE
  - Sampling (top_k, penalties, seed, logprobs, stop sequences) — REWRITE
- **LLM Internals** (transformer, attention, KV cache, prefill / decode and what they mean for latency) — REWRITE
- **Model Adaptation** (prompting vs RAG vs fine-tuning, local / self-hosted models) — REWRITE
  - Fine-Tuning — REWRITE
  - (Quantization and Model Serving merged into Model Adaptation as sections)
- **Prompt Engineering** (prompt versioning, JSON schema, validation + retry) — REWRITE
  - Prompt Techniques — REWRITE
  - (Constrained Decoding merged into Prompt Engineering as a section)
- **AI Agents** (agent loop, human-in-the-loop writes, rule-based router) — REWRITE
  - Model Context Protocol — REWRITE
  - Context Engineering (what goes into the context window, history compaction, agent memory, the harness around the model) — REWRITE
  - Agent Patterns — REWRITE
  - Agent Frameworks — REWRITE
  - AI-Assisted Development (agent workflow for coding, setting tasks and edge cases, reviewing generated code) — STUB
- **LLM Operations** (caching, observability, cost, graceful degradation) — REWRITE
  - Semantic Caching — REWRITE
  - LLM Observability — REWRITE
  - Model Routing (cheap vs strong model, cascades, fallbacks, routing by task) — REWRITE
- **LLM Security** (PII, prompt injection, synthetic data) — REWRITE
  - Prompt Injection — REWRITE
  - PII Redaction — REWRITE

### Retrieval — folder `Retrieval`
- **Vector Search** (embeddings, pgvector / HNSW, chunking) — REWRITE
  - Embedding Models — REWRITE
  - Vector Indexes — REWRITE
  - Chunking — REWRITE
  - Ingestion Pipeline (load, parse, clean, chunk, embed, upsert; re-indexing, deletes, embedding-model versions) — REWRITE
- **Hybrid Search** (full-text, RRF, hard filters, zero results, dedup) — REWRITE
  - Full-Text Search — REWRITE
  - (BM25 merged into Full-Text Search as a section)
  - Rank Fusion — REWRITE
- **Query Understanding** (intent extraction into filters, HyDE) — REWRITE
  - Query Rewriting — REWRITE
- **Reranking** (cross-encoder, LLM listwise) — REWRITE
- **RAG** (RAG, code quality gates, explanations) — REWRITE
  - RAG Patterns (agentic and multi-hop RAG, Self-RAG, CRAG, GraphRAG) — REWRITE

### Recommendations — folder `Recommendations`
- **Recommender Systems** (content-based, cold start, intent parsing, digest) — REWRITE
  - Collaborative Filtering — REWRITE
  - Recommendation Pipeline — REWRITE
  - Diversity — REWRITE

### Evaluation — folder `Evaluation`
- **LLM Evaluation** (golden sets, nDCG / MRR / recall, LLM-as-judge, ablations, no-answer queries) — REWRITE
  - Retrieval Metrics — REWRITE
  - LLM-as-a-Judge — REWRITE
  - LLM Benchmarks (public benchmarks, MTEB, Arena, contamination, why leaderboards differ from your product) — REWRITE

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
- Async Streams ← async iterators are always classes (from Async and Await, 2026-12-16)
- Generic Math ← static abstract members and math over `T` (from Generics, 2026-12-17)
- Reflection ← open and closed generic types, `MakeGenericType`, its limits under Native AOT (from Generics, 2026-12-17)
- Deadlocks ← how a race condition differs from a deadlock (from Race Conditions, 2026-12-17)
- Concurrency Tokens ← lost updates between service instances: a conditional `UPDATE`, a unique index as a guard (from Race Conditions, 2026-12-17)
- Locking and MVCC ← SQL Server deadlocks: the victim and error 1205, the deadlock graph, fixing by access order and indexes (from Deadlocks, 2026-12-17)
- Distributed Locks ← named `Mutex` and `Semaphore` across processes on one machine, abandoned mutex, SQL Server `sp_getapplock` (from Locks and Synchronization, 2026-12-17)
- Parallel Programming ← limiting concurrent async operations over a large collection: `Parallel.ForEachAsync`, `MaxDegreeOfParallelism`, `SemaphoreSlim` (from Task and TaskScheduler, 2026-12-19)
- SynchronizationContext and ConfigureAwait ← `ConfigureAwait` on a `ValueTask` (from ValueTask, 2026-12-19)
- Task and TaskScheduler ← how `await` returns to a non-default `TaskScheduler.Current` (from SynchronizationContext and ConfigureAwait, 2026-12-19)
- Immutable Collections ← `ImmutableDictionary` / `ImmutableList` and structural sharing, publishing a new version by swapping a reference, when they beat concurrent collections (from Concurrent Collections, 2026-12-19)
- Cache Strategies ← an in-process cache: `IMemoryCache` vs a `ConcurrentDictionary`, expiration and size limits (from Concurrent Collections, 2026-12-19)
- HttpClient Factory ← whether to dispose `HttpClient`: reuse, DNS changes, handler lifetime (from IDisposable and Finalizers, 2026-12-19)
- Error Handling ← global exception handling in ASP.NET Core: `UseExceptionHandler`, `IExceptionHandler`, the developer exception page (from Exceptions, 2026-12-19)
- Generic Host ← how the environment name (`ASPNETCORE_ENVIRONMENT` / `DOTNET_ENVIRONMENT`) picks `appsettings.{Environment}.json` (from Configuration and Options, 2026-12-19)

## Proposals

New notes suggested by `/note`, for the author to review in a batch:
`- <title> (<scope>) — folder <folder> (from <source note>, <date>)`.

- Signaling Primitives (`Monitor.Wait`/`Pulse`, `ManualResetEventSlim`, `CountdownEvent`, `Barrier`, `SpinLock`: how threads wait for a signal rather than a lock) — folder Programming/Concurrency (from Locks and Synchronization, 2026-12-17)
- Custom IValueTaskSource (implementing a reusable operation object with `ManualResetValueTaskSourceCore<T>`) — folder Programming/Concurrency (from ValueTask, 2026-12-19)
- Unsafe Code and Interop (pointers, `fixed`, pinning, `Memory<T>.Pin`, `MemoryMarshal`, P/Invoke buffers) — folder Programming/Runtime (from Span and Memory, 2026-12-19)
- Memory Leak Tests (`WeakReference` + `GC.Collect` in unit tests, Debug lifetime extension of locals) — folder Programming/Testing (from Memory Leaks, 2026-12-19)
- Comparison and Ordering (`IComparable<T>`, `IComparer<T>`, `Comparer<T>.Default`, keeping `CompareTo` consistent with `Equals`, sort stability) — folder Programming/CSharp (from Equality and Hashing, 2026-12-19)
- Service Registration (how the container picks an implementation: several registrations and `IEnumerable<T>`, `TryAdd`, keyed services, open generics, factories, decorators, third-party containers, circular dependencies) — folder Programming/DotNet (from Dependency Injection, 2026-12-19)

