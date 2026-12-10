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
  - Async State Machine — STUB
  - Task and TaskScheduler — STUB
  - ValueTask — STUB
  - CancellationToken — STUB
  - SynchronizationContext and ConfigureAwait — STUB
  - Async Streams (`IAsyncEnumerable`) — STUB
  - Thread Pool Starvation (sync over async) — STUB
- **Hub: Multithreading** — DONE (absorbed `Concurrency vs Parallelism`)
  - Thread Pool — DONE (file `Threads and the Thread Pool`)
  - Locks and Synchronization (`lock`/`Monitor`, `SemaphoreSlim`, `Interlocked`, `ReaderWriterLockSlim`) — STUB
  - Race Conditions — STUB
  - Deadlocks — STUB
  - Concurrent Collections — STUB
  - Parallel Programming (`Parallel`, PLINQ, `Parallel.ForEachAsync`) — STUB
  - Channels (producer / consumer, bounded channels, backpressure) — STUB
  - Memory Model and `volatile` — STUB (advanced)
  - Timers (`PeriodicTimer`, `System.Threading.Timer`, timers in background services) — STUB (P2)
  - TPL Dataflow — STUB (P3)

### Runtime — P1
- **Hub: Memory Management** — DONE
  - Stack vs Heap — DONE
  - Value vs Reference Types (incl. boxing) — DONE
  - Garbage Collection (generations, LOH, workstation vs server GC) — DONE
  - IDisposable and Finalizers — DONE
  - Memory Leaks — DONE
  - Span and Memory — DONE (file `Runtime/Spans.md`, title "Span and Memory")
  - Object Pooling (`ArrayPool`, `ObjectPool`, `stackalloc`, reducing allocations) — STUB
- **Hub: CLR Execution** — DONE
  - CLR and JIT (tiered compilation, ReadyToRun, Native AOT) — DONE
  - Assemblies and Loading — DONE (file `Runtime/Assemblies.md`, title "Assemblies and Loading")
  - Reflection — DONE
  - Static Members and Type Initialization — DONE
- **Hub: Performance Diagnostics** — STUB (P2)
  - Benchmarking (BenchmarkDotNet, measuring in Release) — STUB
  - Profiling (dotnet-counters, dotnet-trace, dotTrace, PerfView) — STUB
  - Memory Dumps (dotnet-dump, dotnet-gcdump, comparing two dumps) — STUB
  - GC Tuning (server GC in containers, `GCHeapHardLimit`, DATAS) — STUB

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
- **Hub: C# Language Features** — STUB (file `CSharp/CSharp Language Features.md`)
  - Delegates and Events — STUB
  - Lambdas and Closures (captured variables, hidden allocations) — STUB
  - LINQ (deferred execution, `IEnumerable` vs `IQueryable`) — STUB
  - Pattern Matching — STUB
  - Exceptions — STUB
  - Collections Internals (`List`, `Dictionary`, `HashSet`) — STUB
  - Immutable Collections (`ImmutableArray`, `FrozenDictionary`) — STUB (P2)
  - Source Generators — STUB (P3)

### .NET Hosting — P1
- **Hub: Application Hosting** — STUB (folder `DotNet`)
  - Generic Host — STUB
  - Dependency Injection (lifetimes, captive dependencies) — DONE
  - Configuration and Options — STUB
  - Logging — STUB
  - Background Services (`IHostedService`, `BackgroundService`) — STUB
  - Health Checks (liveness vs readiness in ASP.NET Core) — STUB
  - HttpClient Factory (socket exhaustion, typed clients, resilience handlers) — STUB
  - Graceful Shutdown (host shutdown, draining requests) — STUB (P2)

### ASP.NET Core — P1
- **Hub: ASP.NET Core Request Pipeline** — STUB (folder `AspNetWebApi`)
  - Middleware Pipeline — STUB
  - Routing — STUB
  - Model Binding and Validation — STUB
  - Filters — STUB
  - Minimal APIs vs Controllers — STUB
  - Error Handling (`ProblemDetails`) — STUB
  - Authentication — STUB
  - Authorization — STUB
  - CORS — STUB
  - Output Caching (output cache, response caching, `HybridCache` in endpoints) — STUB (P2)
  - Pagination (offset vs keyset / cursor) — STUB (P2)
  - OpenAPI — STUB (P3)

### Testing — P2
- **Hub: Testing Strategy** — STUB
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
- **Hub: Object-Oriented Design** — STUB (folder `Paradigms`)
  - Object-Oriented Programming — STUB
  - SOLID Principles — STUB
  - Design Patterns — STUB
  - Creational Patterns (factory, builder, singleton vs DI lifetime) — STUB
  - Structural Patterns (decorator, adapter, facade) — STUB
  - Behavioral Patterns (strategy, mediator, chain of responsibility, observer, state) — STUB
  - Composition over Inheritance — STUB
  - Functional Programming — STUB
- **Hub: Code Quality** — STUB (folder `CleanCode`)
  - Naming — STUB
  - Code Smells — STUB
  - Refactoring — STUB

## Data Persistence — P1
- **Hub: Relational Databases** — STUB (folder `Data Persistence/RelationalDatabases`)
  - Indexes (B-tree, covering, composite) — STUB
  - Transactions and Isolation Levels — STUB
  - Locking and MVCC (optimistic vs pessimistic, database deadlocks) — STUB
  - Query Plans (reading a plan, sargability, statistics, parameter sniffing) — STUB
  - Normalization — STUB
  - Window Functions and CTE — STUB (P2)
  - Schema Changes (zero-downtime migrations, expand-contract) — STUB
- **Hub: PostgreSQL** — STUB (P2) (folder `Data Persistence/Postgres`)
  - VACUUM and Bloat — STUB
  - JSONB — STUB
  - PostgreSQL Indexes (GIN, GiST, BRIN) — STUB
  - Table Partitioning — STUB
- **Hub: Entity Framework Core** — STUB (folder `Data Persistence/EFCore`)
  - Change Tracking — STUB
  - Loading Strategies and N+1 (incl. cartesian explosion, split queries) — STUB
  - Migrations — STUB
  - EF Core Performance — STUB
  - DbContext Lifetime (thread safety, pooling) — STUB
  - Concurrency Tokens (optimistic concurrency, `RowVersion`) — STUB
  - Bulk Operations (raw SQL, `ExecuteUpdate`, `ExecuteDelete`) — STUB (P2)
  - Interceptors and Query Filters (soft delete, multi-tenancy) — STUB (P2)
  - Dapper (when it beats EF Core) — STUB (P2)
- **Hub: Caching** — STUB (folder `Data Persistence/Cache`)
  - Cache Strategies (cache-aside, write-through) and Invalidation — STUB
  - Distributed Cache (Redis) — STUB
  - Cache Stampede (locking, request coalescing, early refresh) — STUB
  - Eviction Policies (LRU, LFU, TTL) — STUB
  - Hybrid Cache (multi-level cache, `HybridCache`) — STUB
  - Redis Internals (data structures, persistence RDB / AOF, Cluster, Sentinel) — STUB (P2)
- **Hub: NoSQL** — STUB (P2) (folder `Data Persistence/NoSqlDatabases`)
  - Document Databases (MongoDB, Cosmos DB, embed vs reference) — STUB
  - Partition Keys (Cosmos DB RU, hot partitions, DynamoDB) — STUB
  - Wide-Column and Graph Stores — STUB (P3)
  - SQL vs NoSQL — STUB

## Networks — P2
- **Hub: HTTP** — STUB (folder `Networks/HttpProtocol`)
  - HTTP Semantics (methods, status codes, safety and idempotency) — STUB
  - HTTP Versions (1.1, 2, 3) — STUB
  - HTTP Caching — STUB
  - TLS Handshake — STUB
- **Hub: Network Fundamentals** — STUB (folder `Networks/NetworkFundamentals`)
  - TCP vs UDP — STUB
  - DNS — STUB
- **Hub: API Styles** — STUB (folder `Networks/ApiStyles`)
  - REST vs gRPC vs GraphQL — STUB
  - gRPC (protobuf, HTTP/2, streaming, deadlines) — STUB
  - API Versioning (additive changes, deprecation, backward / forward compatibility) — STUB
  - Real-Time (WebSockets, SignalR) — STUB
  - Webhooks (signing, retries, idempotent receivers) — STUB (P3)

## Architecture — P1
- **Hub: Distributed Systems** — STUB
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
- **Hub: Messaging** — STUB (folder `Architecture/AsyncMessaging`)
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
- **Hub: Architecture Styles** — STUB (folder `Architecture/ArchitectureStyles`)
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
- **Hub: System Design** — STUB (folder `Architecture/SystemDesign`)
  - Back-of-the-Envelope Estimation (QPS, storage, memory, latency numbers) — STUB
  - Scaling and Load Balancing (L4 vs L7, algorithms, SSL termination, stateless services) — STUB
  - Sharding and Replication — STUB
  - Consistent Hashing — STUB (P2)
  - Rate Limiting — STUB
  - API Gateway (YARP, service discovery, BFF) — STUB
  - Availability (nines, redundancy, single points of failure) — STUB
  - Multi-Tenancy (database / schema / row per tenant) — STUB (P2)
  - CDN — STUB (P3)
- **Hub: System Design Cases** — STUB (P2; each sub-note is one worked design: requirements → estimates → HLD → LLD → trade-offs) (folder `Architecture/SystemDesignCases`)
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
- **Hub: Technical Leadership** — STUB (placement to confirm) (folder `Architecture/TechLeadership`)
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
- **Hub: Web Application Security** — STUB (folder `Security/WebSecurity`)
  - OWASP Top 10 — STUB
  - OAuth 2.0 and OpenID Connect — STUB
  - JWT — STUB
  - Password Hashing and Secrets Management — STUB
  - Service-to-Service Auth (client credentials, mTLS, managed identity) — STUB
  - RBAC vs ABAC — STUB (P3)
  - Encryption (at rest, in transit, key management) — STUB (P3)
  - Personal Data Protection (PII, GDPR basics) — STUB (P3)

## DevOps — P2
- **Hub: Containers** — STUB (folder `DevOps/Kubernetes`)
  - Docker — STUB
  - Container Images (multi-stage builds, chiseled .NET images, non-root, image scanning) — STUB
  - Kubernetes Basics — STUB
  - Kubernetes Workloads (Pod, Deployment, Service, Ingress, ConfigMap, Secret) — STUB
  - Health Probes (liveness, readiness, startup, graceful shutdown on SIGTERM) — STUB
  - Resource Limits (requests / limits, OOMKilled, CPU throttling, QoS classes) — STUB
  - Autoscaling (HPA, Cluster Autoscaler, KEDA) — STUB
  - Helm — STUB
  - Kubernetes Troubleshooting (CrashLoopBackOff, Pending, ImagePullBackOff) — STUB (P3)
- **Hub: CI/CD** — STUB (folder `DevOps/CiCd`)
  - Deployment Strategies (rolling, blue-green, canary, rollback) — STUB
  - Feature Flags — STUB
  - Database Migrations in Pipelines — STUB
  - GitOps (Argo CD, Flux) — STUB (P3)
  - Branching Strategies (trunk-based vs GitFlow) — STUB (P3)
  - Supply Chain Security (dependency scanning, SBOM, image signing) — STUB (P3)
- **Hub: Observability** — STUB (folder `DevOps/Monitoring`)
  - Logs, Metrics, Traces (OpenTelemetry) — STUB
  - Structured Logging (Serilog, fields, correlation) — STUB
  - Metrics (RED, USE, golden signals, percentiles) — STUB
  - Prometheus (pull model, PromQL, Grafana dashboards) — STUB
  - Distributed Tracing (trace, span, context propagation, `ActivitySource`) — STUB
  - Service Level Objectives (SLI, SLO, SLA, error budgets) — STUB
  - Alerting (what to alert on, noise, on-call) — STUB (P3)
- **Hub: Infrastructure as Code** — STUB (P3) (folder `DevOps/InfrastructureAsCode`)
  - Terraform (state, modules, plan / apply) — STUB
  - Bicep — STUB

## Cloud — P3
- **Hub: Cloud Fundamentals** — STUB (folder `Cloud/CloudFundamentals`)
  - Core Services (compute, storage, queues) — STUB
  - Serverless — STUB
  - Compute Options (VM vs PaaS vs containers vs serverless, cost) — STUB
  - Cloud Networking (VNet / VPC, subnets, private endpoints, NAT) — STUB
  - Managed Identity and Secrets (Key Vault, Secrets Manager, rotation) — STUB
  - Disaster Recovery (RPO, RTO, multi-region) — STUB
  - Cloud Cost Optimization — STUB

## Computer Science — P2
- **Hub: Data Structures and Algorithms** — STUB (folder `Computer Science/DataStructures`)
  - Big-O — STUB
  - Hash Tables — STUB
  - Trees and Graphs — STUB
  - Heaps (priority queues, `PriorityQueue<TElement, TPriority>`) — STUB
  - Tries — STUB (P3)
  - Sorting — STUB
  - Binary Search (incl. search on the answer) — STUB
  - LRU Cache (implementing LRU and LFU caches — a common senior coding task) — STUB
- **Hub: Algorithm Patterns** — STUB (recognizing a pattern from constraints and trigger phrases) (folder `Computer Science/AlgorithmPatterns`)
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
  - AI-Assisted Development (agent workflow for coding, setting tasks and edge cases, reviewing generated code) — STUB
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
