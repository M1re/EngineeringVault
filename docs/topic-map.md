# Topic Map

The study roadmap for a **senior / tech lead .NET backend engineer** and the queue for the note
pipeline (#21). Each **hub** note covers a whole topic, from the basics to advanced, with a short
overview of every sub-topic. Each sub-topic that needs depth gets its own **sub-note**, linked from
the hub. Hub notes live in the sub-topic folder next to their sub-notes.

Markers: **DONE** — written, reviewed, `status: done` · **NEW** — no file yet · **STUB** — an empty `new` stub exists · **REWRITE** — a written
note exists and is rewritten by the pipeline · **MERGE** — folded into the hub, the file is deleted
· **MOVE** — the file moves to another folder.

Priority: **P1** first (the core of .NET backend interviews), then **P2**, then **P3**. A marker like
"(P3)" on a single line overrides its group's priority.

Text in parentheses after a title is the scope of the note, not part of its title: the note-writer
title style (1–2 words, no "and"-pairs) applies when the file is created.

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
  - Channels (producer / consumer, bounded channels, backpressure) — NEW
  - Memory Model and `volatile` — NEW (advanced)
  - Timers (`PeriodicTimer`, `System.Threading.Timer`, timers in background services) — NEW (P2)
  - TPL Dataflow — NEW (P3)

### Runtime — P1
- **Hub: Memory Management** — DONE
  - Stack vs Heap — DONE
  - Value vs Reference Types (incl. boxing) — DONE
  - Garbage Collection (generations, LOH, workstation vs server GC) — DONE
  - IDisposable and Finalizers — DONE
  - Memory Leaks — DONE
  - Span and Memory — DONE (file `Runtime/Spans.md`, title "Span and Memory")
  - Object Pooling (`ArrayPool`, `ObjectPool`, `stackalloc`, reducing allocations) — NEW
- **Hub: CLR Execution** — DONE
  - CLR and JIT (tiered compilation, ReadyToRun, Native AOT) — DONE
  - Assemblies and Loading — DONE (file `Runtime/Assemblies.md`, title "Assemblies and Loading")
  - Reflection — DONE
  - Static Members and Type Initialization — DONE
- **Hub: Performance Diagnostics** — NEW (P2)
  - Benchmarking (BenchmarkDotNet, measuring in Release) — NEW
  - Profiling (dotnet-counters, dotnet-trace, dotTrace, PerfView) — NEW
  - Memory Dumps (dotnet-dump, dotnet-gcdump, comparing two dumps) — NEW
  - GC Tuning (server GC in containers, `GCHeapHardLimit`, DATAS) — NEW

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
  - Lambdas and Closures (captured variables, hidden allocations) — NEW
  - LINQ (deferred execution, `IEnumerable` vs `IQueryable`) — STUB
  - Pattern Matching — STUB
  - Exceptions — STUB
  - Collections Internals (`List`, `Dictionary`, `HashSet`) — NEW
  - Immutable Collections (`ImmutableArray`, `FrozenDictionary`) — NEW (P2)
  - Source Generators — NEW (P3)

### .NET Hosting — P1
- **Hub: Application Hosting** — NEW (folder `DotNet`)
  - Generic Host — STUB
  - Dependency Injection (lifetimes, captive dependencies) — DONE
  - Configuration and Options — STUB
  - Logging — NEW
  - Background Services (`IHostedService`, `BackgroundService`) — NEW
  - Health Checks (liveness vs readiness in ASP.NET Core) — NEW
  - HttpClient Factory (socket exhaustion, typed clients, resilience handlers) — NEW
  - Graceful Shutdown (host shutdown, draining requests) — NEW (P2)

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
  - Output Caching (output cache, response caching, `HybridCache` in endpoints) — NEW (P2)
  - Pagination (offset vs keyset / cursor) — NEW (P2)
  - OpenAPI — NEW (P3)

### Testing — P2
- **Hub: Testing Strategy** — NEW
  - Unit Testing — STUB
  - Integration Testing — STUB
  - Test Doubles — STUB
  - Test-Driven Development — STUB
  - Testcontainers (real databases and brokers in tests) — NEW
  - Load Testing (k6, NBomber, what to measure) — NEW
  - Contract Testing — NEW (P3)
  - Architecture Tests (NetArchTest, ArchUnitNET) — NEW (P3)
  - Mutation Testing (Stryker, why coverage lies) — NEW (P3)

### Design — P2
- **Hub: Object-Oriented Design** — NEW (folder `Paradigms`)
  - Object-Oriented Programming — STUB
  - SOLID Principles — STUB
  - Design Patterns — STUB
  - Creational Patterns (factory, builder, singleton vs DI lifetime) — NEW
  - Structural Patterns (decorator, adapter, facade) — NEW
  - Behavioral Patterns (strategy, mediator, chain of responsibility, observer, state) — NEW
  - Composition over Inheritance — NEW
  - Functional Programming — STUB
- **Hub: Code Quality** — NEW (folder `CleanCode`)
  - Naming — STUB
  - Code Smells — STUB
  - Refactoring — STUB

## Data Persistence — P1
- **Hub: Relational Databases** — NEW
  - Indexes (B-tree, covering, composite) — NEW
  - Transactions and Isolation Levels — NEW
  - Locking and MVCC (optimistic vs pessimistic, database deadlocks) — NEW
  - Query Plans (reading a plan, sargability, statistics, parameter sniffing) — NEW
  - Normalization — NEW
  - Window Functions and CTE — NEW (P2)
  - Schema Changes (zero-downtime migrations, expand-contract) — NEW
- **Hub: PostgreSQL** — NEW (P2)
  - VACUUM and Bloat — NEW
  - JSONB — NEW
  - PostgreSQL Indexes (GIN, GiST, BRIN) — NEW
  - Table Partitioning — NEW
- **Hub: Entity Framework Core** — NEW
  - Change Tracking — NEW
  - Loading Strategies and N+1 (incl. cartesian explosion, split queries) — NEW
  - Migrations — NEW
  - EF Core Performance — NEW
  - DbContext Lifetime (thread safety, pooling) — NEW
  - Concurrency Tokens (optimistic concurrency, `RowVersion`) — NEW
  - Bulk Operations (raw SQL, `ExecuteUpdate`, `ExecuteDelete`) — NEW (P2)
  - Interceptors and Query Filters (soft delete, multi-tenancy) — NEW (P2)
  - Dapper (when it beats EF Core) — NEW (P2)
- **Hub: Caching** — NEW
  - Cache Strategies (cache-aside, write-through) and Invalidation — NEW
  - Distributed Cache (Redis) — NEW
  - Cache Stampede (locking, request coalescing, early refresh) — NEW
  - Eviction Policies (LRU, LFU, TTL) — NEW
  - Hybrid Cache (multi-level cache, `HybridCache`) — NEW
  - Redis Internals (data structures, persistence RDB / AOF, Cluster, Sentinel) — NEW (P2)
- **Hub: NoSQL** — NEW (P2)
  - Document Databases (MongoDB, Cosmos DB, embed vs reference) — NEW
  - Partition Keys (Cosmos DB RU, hot partitions, DynamoDB) — NEW
  - Wide-Column and Graph Stores — NEW (P3)
  - SQL vs NoSQL — NEW

## Networks — P2
- **Hub: HTTP** — NEW
  - HTTP Semantics (methods, status codes, safety and idempotency) — NEW
  - HTTP Versions (1.1, 2, 3) — NEW
  - HTTP Caching — NEW
  - TLS Handshake — STUB
- **Hub: Network Fundamentals** — NEW
  - TCP vs UDP — NEW
  - DNS — NEW
- **Hub: API Styles** — NEW
  - REST vs gRPC vs GraphQL — NEW
  - gRPC (protobuf, HTTP/2, streaming, deadlines) — NEW
  - API Versioning (additive changes, deprecation, backward / forward compatibility) — NEW
  - Real-Time (WebSockets, SignalR) — NEW
  - Webhooks (signing, retries, idempotent receivers) — NEW (P3)

## Architecture — P1
- **Hub: Distributed Systems** — NEW
  - CAP and Consistency Models (incl. PACELC, read-your-writes) — NEW
  - Idempotency — REWRITE (folder `Reliability`)
  - Retries, Timeouts and Circuit Breakers (Polly, `Microsoft.Extensions.Resilience`) — NEW
  - Bulkheads and Graceful Degradation (cascading failures, fallbacks, load shedding) — NEW
  - Saga (choreography vs orchestration, compensations) — NEW
  - Transactional Outbox — NEW
  - Inbox Pattern (deduplication of incoming messages) — NEW
  - Two-Phase Commit (and why microservices avoid it) — NEW (P2)
  - Distributed Locks (Redis locks and their limits, fencing tokens) — NEW (P2)
  - Leader Election and Consensus (Raft at idea level) — NEW (P3)
  - Correlation and Ordering (correlation ID, Lamport clocks) — NEW (P3)
- **Hub: Messaging** — NEW
  - Queues vs Topics — NEW
  - Delivery Guarantees — NEW
  - Message Ordering (partition keys, sessions) — NEW
  - Dead Letter Queues (retry queues, backoff, poison messages) — NEW
  - Kafka (partitions, offsets, consumer groups, rebalancing, retention, compaction) — NEW
  - Kafka Delivery (acks, idempotent producer, transactions, exactly-once) — NEW (P2)
  - RabbitMQ (exchanges, ack / nack, prefetch, quorum queues) — NEW
  - Cloud Brokers (Azure Service Bus, Amazon SQS / SNS, Event Hubs) — NEW
  - MassTransit (consumers, sagas, outbox in .NET) — NEW (P2)
  - Schema Evolution (Avro / Protobuf, schema registry) — NEW (P3)
- **Hub: Architecture Styles** — NEW
  - Monolith, Modular Monolith, Microservices (incl. distributed monolith) — NEW
  - Strangler Fig (migrating a monolith step by step) — NEW
  - Clean Architecture — NEW
  - Vertical Slice Architecture — NEW (P2)
  - Hexagonal Architecture (ports and adapters, compared with Clean and Onion) — NEW (P3)
  - Domain-Driven Design — NEW
  - Bounded Contexts (context mapping, anti-corruption layer) — NEW
  - Aggregates (entities, value objects, consistency boundaries) — NEW
  - Domain Events — NEW
  - CQRS — NEW
  - Event Sourcing (event store, snapshots, event versioning) — NEW
- **Hub: System Design** — NEW
  - Back-of-the-Envelope Estimation (QPS, storage, memory, latency numbers) — NEW
  - Scaling and Load Balancing (L4 vs L7, algorithms, SSL termination, stateless services) — NEW
  - Sharding and Replication — NEW
  - Consistent Hashing — NEW (P2)
  - Rate Limiting — NEW
  - API Gateway (YARP, service discovery, BFF) — NEW
  - Availability (nines, redundancy, single points of failure) — NEW
  - Multi-Tenancy (database / schema / row per tenant) — NEW (P2)
  - CDN — NEW (P3)
- **Hub: System Design Cases** — NEW (P2; each sub-note is one worked design: requirements → estimates → HLD → LLD → trade-offs)
  - URL Shortener — NEW
  - Rate Limiter Service — NEW
  - Notification System — NEW
  - News Feed — NEW
  - Chat System — NEW
  - Payment System — NEW
  - Search Platform (indexing pipeline, rebuilds, relevance) — NEW
  - Subscription Platform (hundreds of millions of users) — NEW
  - File Processing Pipeline (upload, queue, workers) — NEW
  - Job Scheduler — NEW (P3)
- **Hub: Technical Leadership** — NEW (placement to confirm)
  - Architecture Decision Records — NEW
  - Code Review — NEW
  - Technical Debt — NEW
  - Estimation and Planning (spike, options, POC, decomposition) — NEW
  - Incident Management and Postmortems — NEW
  - Technical Proposals (RFC, design docs, C4 diagrams) — NEW (P2)
  - Stakeholder Communication (cost, risk and time language, disagreeing with a decision) — NEW (P2)
  - Mentoring and Onboarding — NEW (P2)

Behavioral interview stories (STAR) are personal and stay outside this public vault.

## Security — P2
- **Hub: Web Application Security** — NEW
  - OWASP Top 10 — NEW
  - OAuth 2.0 and OpenID Connect — NEW
  - JWT — NEW
  - Password Hashing and Secrets Management — NEW
  - Service-to-Service Auth (client credentials, mTLS, managed identity) — NEW
  - RBAC vs ABAC — NEW (P3)
  - Encryption (at rest, in transit, key management) — NEW (P3)
  - Personal Data Protection (PII, GDPR basics) — NEW (P3)

## DevOps — P2
- **Hub: Containers** — NEW
  - Docker — NEW
  - Container Images (multi-stage builds, chiseled .NET images, non-root, image scanning) — NEW
  - Kubernetes Basics — NEW
  - Kubernetes Workloads (Pod, Deployment, Service, Ingress, ConfigMap, Secret) — NEW
  - Health Probes (liveness, readiness, startup, graceful shutdown on SIGTERM) — NEW
  - Resource Limits (requests / limits, OOMKilled, CPU throttling, QoS classes) — NEW
  - Autoscaling (HPA, Cluster Autoscaler, KEDA) — NEW
  - Helm — NEW
  - Kubernetes Troubleshooting (CrashLoopBackOff, Pending, ImagePullBackOff) — NEW (P3)
- **Hub: CI/CD** — NEW
  - Deployment Strategies (rolling, blue-green, canary, rollback) — NEW
  - Feature Flags — NEW
  - Database Migrations in Pipelines — NEW
  - GitOps (Argo CD, Flux) — NEW (P3)
  - Branching Strategies (trunk-based vs GitFlow) — NEW (P3)
  - Supply Chain Security (dependency scanning, SBOM, image signing) — NEW (P3)
- **Hub: Observability** — NEW
  - Logs, Metrics, Traces (OpenTelemetry) — NEW
  - Structured Logging (Serilog, fields, correlation) — NEW
  - Metrics (RED, USE, golden signals, percentiles) — NEW
  - Prometheus (pull model, PromQL, Grafana dashboards) — NEW
  - Distributed Tracing (trace, span, context propagation, `ActivitySource`) — NEW
  - Service Level Objectives (SLI, SLO, SLA, error budgets) — NEW
  - Alerting (what to alert on, noise, on-call) — NEW (P3)
- **Hub: Infrastructure as Code** — NEW (P3)
  - Terraform (state, modules, plan / apply) — NEW
  - Bicep — NEW

## Cloud — P3
- **Hub: Cloud Fundamentals** — NEW
  - Core Services (compute, storage, queues) — NEW
  - Serverless — NEW
  - Compute Options (VM vs PaaS vs containers vs serverless, cost) — NEW
  - Cloud Networking (VNet / VPC, subnets, private endpoints, NAT) — NEW
  - Managed Identity and Secrets (Key Vault, Secrets Manager, rotation) — NEW
  - Disaster Recovery (RPO, RTO, multi-region) — NEW
  - Cloud Cost Optimization — NEW

## Computer Science — P2
- **Hub: Data Structures and Algorithms** — NEW
  - Big-O — NEW
  - Hash Tables — NEW
  - Trees and Graphs — NEW
  - Heaps (priority queues, `PriorityQueue<TElement, TPriority>`) — NEW
  - Tries — NEW (P3)
  - Sorting — NEW
  - Binary Search (incl. search on the answer) — NEW
  - LRU Cache (implementing LRU and LFU caches — a common senior coding task) — NEW
- **Hub: Algorithm Patterns** — NEW (recognizing a pattern from constraints and trigger phrases)
  - Two Pointers and Sliding Window — NEW
  - Prefix Sum and Hash Map Counting — NEW
  - Intervals (merge intervals) — NEW
  - Linked List Techniques (fast and slow pointers, in-place reversal) — NEW
  - Tree Traversal (DFS, BFS, backtracking) — NEW
  - Graph Algorithms (BFS, DFS, Dijkstra, topological sort, union-find) — NEW
  - Heap Patterns (top-k, two heaps, k-way merge) — NEW
  - Dynamic Programming (1D, knapsack, 2D strings and grids) — NEW
  - Greedy — NEW
  - Bit Manipulation — NEW (P3)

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
  - AI-Assisted Development (agent workflow for coding, setting tasks and edge cases, reviewing generated code) — NEW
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
10. Messaging, Caching, System Design
11. Containers, CI/CD, Observability
12. The rest by priority; System Design Cases after the building blocks they use
