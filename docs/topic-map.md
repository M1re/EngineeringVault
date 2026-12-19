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
  - Async State Machine (what the compiler generates for an `async` method and what it costs: the generated code in full, its states and how it resumes, the awaiter pattern that makes any type awaitable, the method builder, why the state machine gets boxed when the method first suspends, allocations per call) — REWRITE
  - Task and TaskScheduler (what a `Task` is, a promise of a result that ends in one of three states, and who decides where its code runs: when `Task.Run` helps and when it only wastes a thread, `TaskScheduler` and limiting parallelism, `StartNew` traps, waiting for many tasks with `WhenAll` / `WhenAny`, making your own task with `TaskCompletionSource`, what happens to an exception nobody awaits) — REWRITE
  - ValueTask (why an async method that usually finishes at once still allocates a `Task`, and how `ValueTask<T>` avoids it: what it holds, reusable operation objects and the pooling builder, why it may be awaited only once and never cached, when it is worth choosing) — REWRITE
  - CancellationToken (cooperative cancellation, `OperationCanceledException` and the `Canceled` state, callbacks, linked tokens, timeouts, request cancellation in ASP.NET Core, graceful shutdown of a background worker) — DONE
  - SynchronizationContext and ConfigureAwait (where the code after `await` runs in each app model, `ConfigureAwait(false)`, the UI deadlock on `.Result`, libraries vs apps, `ConfigureAwaitOptions` and `Task.Yield`, ExecutionContext and `AsyncLocal`) — DONE
  - Async Streams (how to produce and consume items that arrive one by one over time without waiting for all of them: what `IAsyncEnumerable<T>` is and how a method returns one, reading a stream with `await foreach`, cancelling a stream) — REWRITE
  - Thread Pool Starvation (how blocked threads starve a server, sync over async, slow thread injection, blocking calls in ASP.NET Core, spotting it with `dotnet.thread_pool.*` metrics and stacks, real fixes vs `SetMinThreads`) — DONE
  - Async Method Rules (what the compiler allows in an `async` method and why: which return types an async method may have, async `Main`, `await` inside `catch` and `finally`, why an async method cannot have `ref`, `out` or `in` parameters) — STUB
- **Multithreading** (what a thread is and what it costs, concurrency vs parallelism and Amdahl's law, why shared state breaks under threads, three ways to thread safety, choosing a thread, a `Task` or async, one `DbContext` used concurrently) — DONE (absorbed `Concurrency vs Parallelism`)
  - Thread Pool (work items, global and local queues, work stealing, how the pool adds threads and hill climbing, minimum threads, when a dedicated thread or `LongRunning` fits better) — DONE (file `Threads and the Thread Pool`)
  - Locks and Synchronization (choosing a primitive, `lock` and `System.Threading.Lock`, lock contention, `SemaphoreSlim` and locking across `await`, `Interlocked` and compare-and-swap, `ReaderWriterLockSlim`) — DONE
  - Race Conditions (what a race is, read-modify-write and `count++`, check-then-act and lazy initialization, torn reads, races in async code, how races show up and how to fix them) — DONE
  - Deadlocks (how two locks block each other, the four Coffman conditions, lock ordering and timeouts, the sync-over-async deadlock, deadlocks on reentry, finding a deadlock in a dump) — DONE
  - Concurrent Collections (how several threads share one collection without breaking it: what goes wrong with a plain `Dictionary`, how `ConcurrentDictionary` stays thread safe and why only a single call is atomic, `GetOrAdd` with a factory, handing work between threads with `ConcurrentQueue` and `BlockingCollection`) — DONE
  - Parallel Programming (how to spread work across all cores and when it pays off: `Parallel.For` and `Parallel.ForEach`, limiting the degree of parallelism, combining results without locking every iteration, PLINQ, running many async operations with a limit with `Parallel.ForEachAsync`) — REWRITE
  - Channels (how a producer and a consumer pass items to each other asynchronously, each at its own pace: producer and consumer over a `Channel<T>`, bounded channels, backpressure when the consumer falls behind) — REWRITE
  - Memory Model and `volatile` (why one thread may not see what another wrote, or may see it in a different order: reordering by the compiler and the CPU, visibility between threads, what `volatile` guarantees, `Volatile.Read` and `Volatile.Write`, memory barriers) — REWRITE
  - Timers (how to run code on a schedule inside a .NET app: which of the .NET timers to pick, `System.Threading.Timer` and why a slow callback overlaps the next one, `PeriodicTimer` and its async loop, a periodic job in a background service) — REWRITE
  - TPL Dataflow (how to build a pipeline of processing steps that pass data to each other: Dataflow blocks, linking blocks, bounded capacity, when Dataflow beats Channels) — STUB (P3)

### Runtime — P1
Overview in `Runtime/index.md`; the hubs Memory Management, CLR Execution and Performance Diagnostics were merged into their notes and deleted (aliases on the index keep the old URLs).
- Value vs Reference Types (what changes when a variable holds the value itself or a reference to it: copying on assignment and in arguments, boxing and where it hides, mutable struct traps, choosing a struct or a class) — REWRITE
- Stack vs Heap (where values live, stack frames, allocation cost, stack overflow, escape analysis) — DONE
- Garbage Collection (how the GC finds and frees objects: generations, mark and compact, LOH, pauses, workstation vs server GC) — DONE
- IDisposable and Finalizers (unmanaged resources and the connection pool, `using`, finalizers and the finalization queue, the dispose pattern and `SuppressFinalize`, `SafeHandle`, ownership in DI, `IAsyncDisposable`, premature disposal) — DONE
- Span and Memory (how to work with a piece of an array, a string or a buffer without copying it: what a `Span<T>` is and why it lives only on the stack, slicing strings without allocations, ref struct restrictions, `Memory<T>` for async code and fields, who owns a buffer) — DONE (file `Runtime/Spans.md`, title "Span and Memory")
  - System.IO.Pipelines (how to read and write a stream of bytes fast without managing buffers by hand: `PipeReader` and `PipeWriter`, `ReadOnlySequence<T>` for data split across buffers, `IBufferWriter<T>`, back-pressure) — STUB
- Object Pooling (how to cut allocations by reusing objects and buffers instead of creating new ones: renting and returning arrays with `ArrayPool<T>`, pooling objects with `ObjectPool<T>`, bugs from using a buffer after returning it, why renting large buffers keeps them off the LOH, when pooling costs more than it saves) — REWRITE
- Memory Leaks (GC roots, leaks through events, static caches and `IMemoryCache` limits, timers, leak vs high memory usage, finding the root with `dumpheap -stat` and `gcroot`, `IOptionsMonitor.OnChange` in a scoped service) — DONE
- CLR and JIT (how IL becomes machine code and how to trade startup time against peak speed: what the JIT does and tiered compilation, ReadyToRun, Native AOT) — REWRITE
  - Runtime Host (what happens before `Main` runs and how the right runtime is chosen: the `dotnet` host and the runtimeconfig file, roll-forward to a newer runtime, framework-dependent vs self-contained apps, matching the runtime in a container image to the app) — STUB
- Assemblies and Loading (what an assembly is and how the runtime finds and loads it: what an assembly contains, `AssemblyLoadContext`, loading and unloading assemblies at run time) — REWRITE (file `Runtime/Assemblies.md`, title "Assemblies and Loading")
  - Library Versioning (how to version a library so that apps using it do not break: semantic versioning of the package, `AssemblyVersion` vs `FileVersion` vs `InformationalVersion`, source vs binary breaking changes, why changing `AssemblyVersion` on every release hurts, strong naming for open-source libraries) — STUB
- Static Members and Type Initialization (when static data gets initialized and why the order can surprise you: static constructors and their thread safety, `beforefieldinit` and lazy vs eager initialization, initialization order across fields and classes, a static constructor that throws and `TypeInitializationException`) — REWRITE
- Reflection (how code can inspect and call types it does not know at compile time, and what that costs: inspecting types and members, invoking them at run time, the cost of reflection, why trimming breaks it) — REWRITE
- Benchmarking (how to measure the speed of code so the numbers can be trusted: why a simple `Stopwatch` loop misleads, BenchmarkDotNet, measuring in Release) — REWRITE
- Profiling (how to find where a running app spends its time and memory: watching live counters with `dotnet-counters`, CPU sampling vs tracing, collecting a trace with `dotnet-trace` and reading it as a flame graph, finding what allocates, profiling safely in production) — REWRITE
- Memory Dumps (how to capture a process's memory and read it later: `dotnet-dump` vs `dotnet-gcdump`, taking a dump on a crash or a hang, reading threads and the heap with SOS commands, taking a dump inside a container) — REWRITE
- GC Tuning (how to configure the GC for a service, especially in a container: server GC in containers, `GCHeapHardLimit`, DATAS, which config source wins, LOH settings) — REWRITE

### C# — P1
Overview in `CSharp/index.md`; the hubs C# Fundamentals, C# Type System and C# Language Features were merged into their notes and deleted (aliases on the index keep the old URLs).
- Variables and Built-in Types (which built-in type to pick for a value and what can go wrong with numbers: `var`, the numeric types, `decimal` vs `double`, overflow and `checked`) — REWRITE
- Type Conversions (how a value of one type becomes another and when that fails: implicit vs explicit conversions, a cast vs `as`, user-defined conversion operators, `Parse` vs `TryParse` vs `Convert`, culture-aware parsing) — REWRITE
- Strings and StringBuilder (why a string never changes and what that costs: immutability, interning, comparing strings, building strings with `StringBuilder`) — REWRITE
  - Globalization and ICU (why the same string code can give different results on another OS or .NET version: NLS vs ICU, invariant globalization mode, culture-sensitive APIs and the analyzers that catch them) — STUB
  - Text Encoding (how text becomes bytes and back without garbled characters: UTF-8 vs UTF-16, the `Encoding` class, the BOM, `Rune`) — STUB
- Arrays and Iterators (how an array works and how a method can return a sequence one item at a time: arrays and their fixed size, multidimensional vs jagged arrays, iterators with `yield return` and `yield break`, what the compiler generates for an iterator) — REWRITE
- Parameters (how arguments reach a method and how a method can change the caller's variable: what `ref`, `out` and `in` change compared with passing by value, optional and named parameters, `params` and `params` collections) — REWRITE
- Enums (how to name a fixed set of values and combine them as flags: enums and their underlying number, why an enum can hold an undefined value, `[Flags]` and combining values) — REWRITE
- Classes and Structs (how to declare your own reference and value types and set them up: declaring a class and a struct, constructors and chaining them, primary constructors, what a struct gets by default, `readonly struct`) — REWRITE
- Properties and Access Modifiers (how a class controls what other code can see and change: properties vs fields, auto-properties, `init`-only setters and `required` members, access levels and their defaults) — REWRITE
- Const vs Readonly (when a value is fixed at compile time and when at run time, and why it matters across assemblies: `const` vs `readonly`, compile-time vs run-time constants, the versioning pitfall when a library changes a `const`) — REWRITE
- Inheritance and Polymorphism (how a derived class changes the behavior of its base and which method actually runs: `virtual` and `override`, calling the base with `base`, hiding with `new`, `sealed`, the order constructors run in and why a virtual call from a constructor is risky) — REWRITE
- Interfaces vs Abstract Classes (when to describe a contract with an interface and when with an abstract class: what each can and cannot hold, default interface methods) — REWRITE
- Records (what a record gives you over a plain class: value equality, copying with `with`, positional records, record structs) — REWRITE
- Equality and Hashing (how .NET decides that two objects are equal and why a `Dictionary` needs a matching hash: `==` vs `Equals`, the `GetHashCode` contract and why a hash must not be stored, equality for your own types with `IEquatable<T>`, equality in class hierarchies, struct keys, a custom `IEqualityComparer<T>`, entity equality by `Id`) — REWRITE
- Exceptions (what happens from `throw` to `catch` and how to handle errors without losing them or paying too much: stack unwinding, which exception type to throw, `throw;` vs `throw ex;`, `finally`, exception filters, the cost of exceptions and the Try-pattern, unhandled and swallowed exceptions) — REWRITE
- Nullable Reference Types (how the compiler warns about a possible null before it crashes at run time: annotations, flow analysis, the `!` operator, enabling it in a project) — REWRITE
- Generics (what generics give over `object`, how the runtime shares or specializes generic code, constraints, comparing values of `T`, variance, static fields per closed type) — DONE
  - Generic Math (how to write one generic method that works with any number type: static abstract and static virtual interface members, the `System.Numerics` interfaces such as `INumber<T>`, writing a generic sum or average, `IParsable<T>` for parsing any `T`, when generic math is worth it) — STUB
- Delegates and Events (how to hand a method to other code as a value so it can be called later, and how an object announces that something happened without knowing who listens: a delegate as a variable that holds a method, `Func` and `Action`, one delegate that calls several methods, what `event` adds on top of a delegate, subscribing and unsubscribing, why a forgotten unsubscribe keeps objects in memory, `async` event handlers) — DONE
- Extension Methods (how to add a method to a type you cannot change and which method the compiler picks: how extension methods bind, why an instance method wins, extensions on interfaces and `null` receivers, extension members such as properties in C# 14) — REWRITE
- LINQ (what a LINQ query really is, a description that runs only when you enumerate it, and where it runs: deferred execution and the iterator pipeline, operators that stream vs operators that read everything first, multiple enumeration, `IEnumerable` vs `IQueryable` and why the same query runs in memory or in SQL, `First` / `Single` / `Any`) — REWRITE
  - Expression Trees (how code can be kept as data that a program inspects, changes or translates: building expression trees by hand, rewriting them with `ExpressionVisitor`, building dynamic predicates for EF Core, compiling an expression into a delegate) — STUB
- Pattern Matching (how to test a value's type and shape and pull data out of it in one step: `is` patterns, `switch` expressions, property patterns, list patterns) — REWRITE
- Lambdas and Closures (how a lambda uses variables of the method it was written in, and what that costs: what the compiler turns a lambda into, delegate vs expression tree, capturing a variable rather than its value, the loop variable trap, hidden allocations and `static` lambdas, local functions, how a closure keeps objects alive) — REWRITE
- Collections Internals (how `List<T>`, `Dictionary<TKey,TValue>` and `HashSet<T>` work inside: growth, hashing and buckets, what operations cost, thread safety) — DONE
  - Specialized Collections (when a collection other than `List` or `Dictionary` is the right choice: `SortedDictionary` vs `SortedList`, `LinkedList`, `Queue` and `Stack`, `PriorityQueue`, what each costs and when it beats `List` or `Dictionary`) — STUB
  - High-Performance Collection APIs (how to avoid copies and double lookups in hot code that uses collections: one lookup instead of a check plus an indexer, getting a ref to a dictionary value, viewing a `List<T>` as a span, looking up a string key by a `ReadOnlySpan<char>` without allocating) — STUB
- Immutable Collections (how to share a collection that nobody can change and what each kind costs: read-only views vs truly immutable collections, `ImmutableArray<T>`, `FrozenDictionary`) — REWRITE
- Source Generators (how code can be written for you at compile time: how a source generator works and when it runs, incremental generators, partial methods and partial members that a generator fills in, the generators built into .NET for logging, regex and JSON, source generators vs reflection at run time) — REWRITE

### .NET Hosting — P1
- Overview in `DotNet/index.md` (the empty Application Hosting hub stub is deleted; alias keeps the URL).
  - Generic Host (what the host is and what it does when an app starts: what the host builds and starts, `IHostApplicationLifetime`, environments, the host builder vs the web application builder) — REWRITE
  - Dependency Injection (how the container creates a class's dependencies and which lifetime to give each service: registering services and constructor injection, transient vs scoped vs singleton, what a scope is in a web request, a singleton that captures a scoped service, scope validation at startup) — REWRITE
  - Configuration and Options (where a setting's value comes from and how it reaches your code as a typed, validated object: configuration providers and which one wins, binding a section to an options class, validating options at startup, `IOptions` vs `IOptionsSnapshot` vs `IOptionsMonitor` and seeing a change without a restart) — REWRITE
  - Logging (how a .NET app writes logs and decides which of them to keep: `ILogger` and categories, log levels and filters per category in configuration, logging providers and where the logs go, the cost of a log call and `[LoggerMessage]`) — REWRITE
  - Background Services (how to run work in the background of a web app and stop it cleanly: `IHostedService` vs `BackgroundService`, what happens when `ExecuteAsync` throws, using scoped services such as `DbContext` from a background loop, stopping on shutdown) — REWRITE
  - Health Checks (how an ASP.NET Core app reports whether it and its dependencies are healthy: registering health checks and mapping their endpoints, separate liveness and readiness endpoints by tags, checking the database and other dependencies, why a liveness check must not depend on them, health statuses and the HTTP codes they return) — REWRITE
  - HttpClient Factory (why creating an `HttpClient` per request breaks a service and how the factory fixes it: socket exhaustion and stale DNS, named and typed clients, handler lifetime and pooling, adding delegating handlers and a resilience pipeline to a client) — REWRITE
  - Graceful Shutdown (how a service stops without losing requests that are already running: what the host does on SIGTERM, the order of shutdown, draining in-flight requests, the shutdown timeout and the pod's termination grace period, the gap before a stopping pod leaves the load balancer) — REWRITE

### ASP.NET Core — P1
- Overview in `AspNetWebApi/index.md` (the empty Request Pipeline hub stub is deleted; alias keeps the URL).
  - Middleware Pipeline (how a request passes through the chain of middleware and back: what a middleware is, why their order matters, short-circuiting the pipeline, writing your own middleware) — REWRITE
  - Routing (how a URL is matched to an endpoint: route templates, constraints, endpoint routing) — REWRITE
  - Model Binding and Validation (how request data becomes method parameters and how invalid input is rejected: where binding takes values from, validation, what the client gets when the JSON body is invalid in minimal APIs vs controllers) — REWRITE
    - JSON Serialization (how System.Text.Json turns objects into JSON and back and where it surprises you: default naming and case-insensitive matching in ASP.NET Core, records and constructor binding, enums and polymorphic types, nullable and required members when reading JSON, source generation, differences from Newtonsoft.Json) — REWRITE
  - Filters (how to run code before and after an MVC action and when a filter fits better than middleware: the filter types and the order they run in, filters vs middleware) — REWRITE
  - Minimal APIs vs Controllers (when to build endpoints with minimal APIs and when with controllers: how the two differ, route groups, endpoint filters) — REWRITE
  - Error Handling (how an API turns an exception or a failed request into a clear error response: global exception handling, `IExceptionHandler`, `ProblemDetails`, choosing the status code) — REWRITE
  - Authentication (how ASP.NET Core learns who the caller is: schemes and handlers, cookies vs bearer tokens, `HttpContext.User` and claims) — REWRITE
  - Authorization (what the caller may do: `[Authorize]`, roles, policies and requirements, resource-based checks) — REWRITE
  - CORS (why a browser blocks a page from calling another site's API and how the server allows it: what the same-origin policy blocks, preflight requests, configuring a CORS policy) — REWRITE
  - Output Caching (how to answer a repeated request without running the endpoint again: the output cache and its policies, varying the cached response by query, header or route, evicting entries by tag, output caching vs response caching) — REWRITE
  - Pagination (how to return a large list page by page and why offset paging slows down on deep pages: offset paging, keyset or cursor paging) — REWRITE
  - OpenAPI (how to describe an API so clients and tools can use it without reading its code: what an OpenAPI document holds, generating it in ASP.NET Core) — STUB (P3)

### Testing — P2
- **Testing Strategy** (what to test and at which level so tests catch bugs without slowing the team: the test pyramid, what each kind of test is for and costs, choosing the mix for a backend service, flaky tests) — STUB
  - Unit Testing (how to write a test that checks one piece of logic quickly and reliably: what a unit is, Arrange-Act-Assert, naming tests, xUnit facts and theories, testing behavior rather than implementation) — STUB
  - Integration Testing (how to test several parts of an app working together through the real HTTP pipeline: what an integration test catches that a unit test does not, `WebApplicationFactory`, replacing services for a test, keeping tests isolated when they share state) — STUB
  - Test Doubles (how to replace a dependency in a test and which kind of stand-in to use: dummies, stubs, fakes, mocks and spies, mocking libraries such as Moq and NSubstitute, why too many mocks make tests brittle) — STUB
  - Test-Driven Development (how writing the test first shapes the code: the red-green-refactor cycle, choosing the next test, classic vs mockist style, when TDD pays off) — STUB
  - Testcontainers (how to run tests against a real database or message broker started in Docker: what Testcontainers does, starting and sharing a container across tests, why the EF Core in-memory provider misleads) — STUB
  - Load Testing (how to find out how much load a service takes before it slows down or fails: load vs stress vs soak tests, k6 and NBomber, what to measure such as latency percentiles and throughput) — STUB
  - Contract Testing (how two services check that they still agree on an API without running together: consumer-driven contracts, Pact, where contract tests sit between unit and end-to-end tests) — STUB (P3)
  - Architecture Tests (how to make architecture rules fail the build when code breaks them: checking layer dependencies and naming rules, NetArchTest, ArchUnitNET) — STUB (P3)
  - Mutation Testing (how to check that tests actually catch bugs: what a mutant is, the mutation score, Stryker, why code coverage lies) — STUB (P3)

### Design — P2
- **Object-Oriented Design** (how to split code into classes so it stays easy to change: cohesion and coupling, Tell Don't Ask and the Law of Demeter, how OOP ideas, SOLID and design patterns build on each other, designing for change vs over-engineering) — STUB (folder `Paradigms`)
  - Object-Oriented Programming (what object-oriented programming gives you and what its four ideas mean in C#: objects as state plus behavior, encapsulation, abstraction, inheritance, polymorphism) — STUB
  - SOLID Principles (what each of the five SOLID principles protects you from in real code: single responsibility, open/closed, Liskov substitution, interface segregation, dependency inversion, a violation and its fix for each) — STUB
  - Design Patterns (what a design pattern is and when using one helps or hurts: the three families of patterns, patterns as a shared vocabulary, overusing patterns, patterns already built into .NET) — STUB
  - Creational Patterns (how to create objects without tying code to concrete classes: factory, builder, the Singleton pattern vs a singleton DI lifetime) — STUB
  - Structural Patterns (how to wrap or combine objects to change their interface or add behavior: decorator, adapter, facade) — STUB
  - Behavioral Patterns (how objects share work and pass requests without depending on each other directly: strategy, mediator, chain of responsibility, observer, state) — STUB
  - Result Pattern (how to return an error as a value instead of throwing it: errors as values vs exceptions, railway-oriented design, the FluentResults, OneOf and ErrorOr libraries) — STUB
  - Composition over Inheritance (why building behavior from small parts is often safer than a deep class hierarchy: the fragile base class problem, composing objects through interfaces and delegation, when inheritance is still the right choice) — STUB
  - Functional Programming (what functional ideas give C# code and where they fit: pure functions and side effects, immutable data, higher-order functions, composing small functions, functional style inside an object-oriented codebase) — STUB
- **Code Quality** (what makes code easy to read and change and how a team keeps it that way: readability over cleverness, small functions, comments that explain why, a shared style enforced by `.editorconfig` and analyzers in the build) — STUB (folder `CleanCode`)
  - Naming (how to choose names that tell the reader what code does: names that reveal intent, C# naming conventions, avoiding abbreviations and encodings, naming booleans and methods) — STUB
  - Code Smells (how to spot code that will be hard to change before it causes bugs: what a code smell is, long methods and large classes, duplicated code, feature envy, primitive obsession, shotgun surgery) — STUB
  - Refactoring (how to change the structure of code without changing what it does: refactoring under tests, small safe steps, extract method and other common refactorings, when to refactor and when to rewrite) — STUB

## Data Persistence — P1
- **Relational Databases** — MERGE: the empty hub stub is deleted, the overview goes to `RelationalDatabases/index.md` (folder `Data Persistence/RelationalDatabases`). Examples use SQL Server (T-SQL). The author is new to SQL: the topic starts from the basics.
  - SQL Basics (how a SQL query picks and orders rows: `SELECT` and `WHERE`, `ORDER BY`, paging with `TOP` and `OFFSET … FETCH`, why `NULL` brings three-valued logic, the logical order in which the parts of a query run) — STUB
  - Aggregation (how to turn many rows into totals and counts: `GROUP BY`, aggregate functions and how they treat `NULL`, why every selected column must be grouped or aggregated, filtering groups with `HAVING` vs rows with `WHERE`, why `COUNT(*)` and `COUNT(col)` give different numbers) — STUB
  - Joins (how to combine rows from several tables and what happens to rows without a match: `INNER`, `LEFT`, `RIGHT`, `FULL` and `CROSS` joins, why a condition in `WHERE` turns a `LEFT JOIN` into an inner one, joining a table to itself, finding rows with no match by an anti-join, `CROSS APPLY` and `OUTER APPLY`) — STUB
  - Subqueries (how to use the result of one query inside another: `IN` vs `EXISTS`, why `NOT IN` breaks when the list has a `NULL`, correlated subqueries) — STUB
  - Window Functions and CTE (how to compute over related rows without collapsing them and how to split a query into named steps: `OVER` with `PARTITION BY` and `ORDER BY`, `ROW_NUMBER` vs `RANK` vs `DENSE_RANK`, `LAG` and `LEAD`, running totals, top-N per group, CTEs and why SQL Server does not store their result, recursive CTEs) — STUB
  - Data Modification (how to add, change and remove rows: `INSERT`, `UPDATE`, `DELETE`, `DELETE` vs `TRUNCATE`, insert-or-update with `MERGE` and why an upsert races under concurrency, getting the changed rows back with `OUTPUT`) — STUB
  - Constraints (how the database itself keeps bad data out: primary keys and choosing one, natural vs surrogate, `IDENTITY` vs GUID, foreign and unique keys, `CHECK` and `NOT NULL`, what cascades do when a parent row is deleted or updated) — STUB
  - Normalization (how to split data into tables so each fact lives in one place and when to break that rule: the normal forms, the anomalies they prevent, when to denormalize) — STUB
  - Indexes (how clustered and nonclustered indexes are built, key lookup and covering indexes, key order in a composite index, what indexes cost) — DONE
    - Special Indexes (when an index on part of a table or on a computed value helps: filtered indexes and why a parameterized query does not use one, indexes on computed columns, indexed views) — STUB
    - Columnstore Indexes (how storing a table by column speeds up analytic queries: column storage, rowgroups and segments, the deltastore, batch mode, when to pick rowstore vs columnstore) — STUB
    - Heaps (what happens to a table without a clustered index and when that is fine: how rows are found by RID, forwarded records, when a heap fits, fixing a heap with `ALTER TABLE ... REBUILD`) — STUB
    - Index Maintenance (why indexes degrade over time and how to keep them healthy: fragmentation and page density, `REBUILD` vs `REORGANIZE`, fill factor, keeping statistics up to date) — STUB
  - Transactions and Isolation Levels (what a transaction guarantees, how isolation levels trade correctness for blocking, opening a transaction from .NET in outline) — DONE
    - Distributed Transactions (how SQL Server and .NET run one transaction across several databases or servers: when `TransactionScope` turns into a distributed transaction, MSDTC and linked servers, transactions across databases on one instance, what .NET supports since .NET 7) — STUB
  - Locking and MVCC (how a database lets many transactions read and write the same rows at once: lock modes and granularity, how row versions are stored, optimistic vs pessimistic concurrency, database deadlocks) — STUB
  - Query Plans (how SQL Server decides how to run a query and how to read its decision: estimated vs actual plans, nested loops vs hash vs merge joins, sargability, selectivity and statistics, why the optimizer skips an index, the plan cache and parameter sniffing, finding slow queries with Query Store) — STUB
  - Schema Changes (how to change a database schema while the application keeps running: why a careless change breaks the running version, which changes lock a large table and how to avoid it, zero-downtime migrations, the expand-contract pattern) — STUB
- **Entity Framework Core** (what EF Core does between C# objects and the database and how its parts fit together: the model built from entity classes, conventions vs Fluent API configuration, how a LINQ query becomes SQL, how tracking, loading and migrations work around the `DbContext`, what an ORM costs you) — STUB (folder `Data Persistence/EFCore`)
  - Change Tracking (how EF Core knows what to write when you call `SaveChanges`: entity states, how changes are detected by comparing with a snapshot, how `SaveChanges` turns changes into SQL, attaching entities the context did not load, `AsNoTracking` when tracking is not needed) — STUB
  - Loading Strategies and N+1 (how EF Core loads related data and why one page can send hundreds of queries: eager, lazy and explicit loading, the N+1 problem, cartesian explosion and split queries) — STUB
  - Migrations (how EF Core keeps the database schema in step with the model: what a migration and the model snapshot are, adding and reviewing a migration, editing the generated code when a rename shows up as a drop and an add, turning migrations into SQL scripts and migration bundles, seeding data) — STUB
  - EF Core Performance (why an EF Core app gets slow and how to find the cause: logging and reading the generated SQL, loading only the needed columns with `Select`, queries that cannot be translated to SQL, compiled queries, how `SaveChanges` batches statements) — STUB
  - DbContext Lifetime (how long one `DbContext` should live and why it must not be shared: what it keeps inside, the change tracker and the connection, scoped per request, why it is not thread safe, `DbContext` pooling) — STUB
  - Concurrency Tokens (how to stop two users from silently overwriting each other's changes: the lost update, optimistic concurrency with a concurrency token, a `RowVersion` column, handling `DbUpdateConcurrencyException` and resolving the conflict) — STUB
  - EF Core Connection Resiliency (how EF Core survives brief database failures: execution strategies and transient errors, why a user transaction must be retried as a whole, a new `DbContext` for each attempt) — STUB
  - Bulk Operations (how to change many rows without loading them into memory: why `SaveChanges` is slow for bulk work, `ExecuteUpdate` and `ExecuteDelete` and why they skip the change tracker, inserting many rows with `SqlBulkCopy`, raw SQL for the rest) — STUB (P2)
  - Interceptors and Query Filters (how to apply one rule to every query or save without repeating it: interceptors, global query filters, soft delete, multi-tenancy) — STUB (P2)
  - Dapper (what a micro-ORM does and when it beats EF Core: writing SQL by hand and mapping rows to objects, parameters, speed compared with EF Core, what you give up) — STUB (P2)
- **Caching** — STUB (folder `Data Persistence/Cache`)
  - Cache Strategies and Invalidation (how a cache speeds up reads and how to keep it from serving stale data: cache-aside, read-through and write-through, expiration, invalidation on change, an in-process `IMemoryCache` vs a plain `ConcurrentDictionary`) — STUB
  - Distributed Cache (how several instances of an app share one cache: why a per-instance cache drifts apart, Redis as a shared cache, `IDistributedCache`, serializing cached values, what happens when Redis is unavailable) — STUB
  - Cache Stampede (what happens when a popular cache entry expires and every request hits the database at once: the stampede, locking, request coalescing, refreshing early) — STUB
  - Eviction Policies (how a full cache decides what to throw away: why a cache needs a size limit, LRU vs LFU vs FIFO and which access patterns each handles badly, eviction vs expiration, how `IMemoryCache` evicts by size and priority, Redis `maxmemory` policies) — STUB
  - Hybrid Cache (how to combine a fast local cache with a shared one: two-level caching, what `HybridCache` adds over `IMemoryCache` and `IDistributedCache`, invalidation by tags, why local copies on other instances go stale, using `HybridCache` in endpoints) — STUB
  - Redis Internals (how Redis stores data and survives restarts and failures: why commands run one at a time and stay fast, its data structures, persistence with RDB and AOF, replication and Sentinel, Redis Cluster) — STUB (P2)
- **NoSQL** — STUB (P2) (folder `Data Persistence/NoSqlDatabases`)
  - Document Databases (how a document database stores data and how to model it: documents vs rows, MongoDB and Cosmos DB, embedding vs referencing) — STUB
  - Partition Keys (how a partitioned database spreads data and why a bad key hurts: how the key maps items to partitions, choosing a partition key, hot partitions, queries that cross partitions and what they cost, Cosmos DB and DynamoDB as examples) — STUB
  - Wide-Column and Graph Stores (how wide-column and graph databases model data and when to pick one: the wide-column model and Cassandra, the graph model of nodes and edges, typical workloads for each) — STUB (P3)
  - SQL vs NoSQL (how to choose between a relational and a NoSQL database: fixed schema vs flexible documents, transactions and consistency, scaling out, query power, typical fits for each) — STUB

## Networks — P2
- **HTTP** (how a client and a server talk over HTTP and how the HTTP notes connect: the request-response model, the message of start line, headers and body, why HTTP is stateless, how HTTP sits on top of TCP and TLS) — STUB (folder `Networks/HttpProtocol`)
  - HTTP Semantics (what an HTTP request and response mean, whatever the HTTP version: methods, status codes, which methods are safe and idempotent and why clients and proxies rely on that) — REWRITE
  - HTTP Versions (how HTTP changed from 1.1 to 2 to 3 and why: connections and head-of-line blocking in HTTP/1.1, multiplexing in HTTP/2, QUIC in HTTP/3) — STUB
  - HTTP Caching (how browsers and proxies reuse a response without asking the server again: `Cache-Control` and freshness, validation with `ETag` and `Last-Modified`, conditional requests and `304 Not Modified`, private vs shared caches) — STUB
  - TLS Handshake (how a client and server agree on keys before any encrypted data flows: what TLS protects, the steps of the handshake, certificates and the chain of trust, what changed in TLS 1.3) — STUB
- **Network Fundamentals** (how data gets from one machine to another across a network: the layers of the network stack, IP addresses and ports, packets and routing, where TCP, UDP and DNS fit in the stack) — STUB (folder `Networks/NetworkFundamentals`)
  - TCP vs UDP (how TCP delivers bytes reliably and in order and why UDP does not: connections and the three-way handshake, retransmission and ordering, flow and congestion control, when UDP fits) — STUB
  - DNS (how a name turns into an IP address: the path from resolver to authoritative server, record types, TTL and caching, why a DNS change takes time to spread) — STUB
  - URL to Response (what happens between opening a URL and getting the response: DNS, TCP, TLS, HTTP, the load balancer, the app) — STUB
- **API Styles** (how a service exposes its operations to clients and what shapes that choice: request-response vs streaming vs server push, who the clients are and what they need, the contract as a promise to clients, contract-first vs code-first design, how the API style notes connect) — STUB (folder `Networks/ApiStyles`)
  - REST vs gRPC vs GraphQL (how to choose a style for an API: what REST, gRPC and GraphQL each optimize for, how each defines its contract, browser support, typical fits for each) — STUB
  - gRPC (how gRPC calls a remote method like a local one: protobuf contracts, HTTP/2 underneath, streaming, deadlines) — STUB
  - API Versioning (how to change an API without breaking its clients: additive changes, backward and forward compatibility, ways to put a version in the request, deprecation) — STUB
  - Real-Time (how a server pushes data to a client without the client asking each time: why plain polling is wasteful, long polling, Server-Sent Events, WebSockets, SignalR and how it picks a transport, scaling out connections with a backplane) — STUB
  - Webhooks (how one system reliably notifies another over HTTP: signing the payload so the receiver can trust it, retries, receivers that handle a repeated call safely) — STUB (P3)

## Architecture — P1
- **Distributed Systems** (why a system spread over several machines is harder than one process: partial failures, why the network is unreliable, the fallacies of distributed computing, why one local transaction no longer covers the whole operation, how the patterns in this area fit together) — STUB
  - CAP and Consistency Models (what a distributed system has to give up when the network fails: the CAP theorem, PACELC, strong vs eventual consistency, read-your-writes) — STUB
  - Idempotency (how to make a repeated request do no harm: why retries and duplicates happen, operations that are idempotent by nature vs ones that need protection, idempotency keys and storing the first response, two copies of a request arriving at the same time, how long to keep the keys, unique constraints and conditional updates in the database) — REWRITE (folder `Reliability`)
  - Retries, Timeouts and Circuit Breakers (how a service survives a slow or failing dependency: timeouts, retries with backoff and jitter, circuit breakers, Polly and `Microsoft.Extensions.Resilience`) — STUB
  - Bulkheads and Graceful Degradation (how to stop one failing part from taking the whole system down: how cascading failures spread, bulkheads that isolate threads and connections per dependency, fallbacks when a dependency is down, load shedding under overload) — STUB
  - Saga (how to run a business transaction across several services without a distributed transaction: choreography vs orchestration, compensations) — STUB
  - Transactional Outbox (how to save data and publish an event without losing one of them: the dual-write problem, the outbox table, the relay that publishes it, duplicates downstream) — STUB
  - Inbox Pattern (how a consumer handles each incoming message only once: the inbox table keyed by message ID, recording the message in the same transaction as its side effects, what happens on a crash between receiving and committing, cleaning up old entries) — STUB
  - Two-Phase Commit (how one transaction commits across several databases and why microservices avoid it: the prepare and commit phases, the coordinator, why participants block when the coordinator fails, the cost in locks and availability) — STUB (P2)
  - Distributed Locks (how several service instances make sure only one of them does a job at a time: Redis locks and their limits, why a lock can expire while its holder still works, fencing tokens) — STUB (P2)
  - Leader Election and Consensus (how several nodes agree on one leader and one value when some of them fail: why consensus needs a majority, Raft at idea level with terms, votes and log replication, what happens during a network split) — STUB (P3)
  - Clocks and Event Ordering (how services put events in order without a shared clock: why wall clocks drift and cannot order events, happened-before, Lamport clocks, vector clocks and spotting concurrent updates) — STUB (P3)
- **Messaging** (why services talk through a message broker instead of direct calls and what that costs: synchronous vs asynchronous communication, decoupling services and buffering load, the price of eventual delivery, how the messaging notes fit together) — STUB (folder `Architecture/AsyncMessaging`)
  - Queues vs Topics (when a message should go to one consumer and when to every subscriber: point-to-point queues, publish-subscribe topics and subscriptions, competing consumers, choosing between them) — STUB
  - Delivery Guarantees (what a message broker can promise about delivery: at-most-once, at-least-once and effectively-once, acknowledgements, why duplicates are normal) — STUB
  - Message Ordering (why messages can arrive out of order and how to keep order where it matters: why parallel consumers break order, partition keys, sessions, what ordering costs in throughput) — STUB
  - Dead Letter Queues (what to do with a message that keeps failing: poison messages, retry queues with backoff, the dead letter queue, inspecting and replaying dead letters) — STUB
  - Kafka (how Kafka stores and delivers messages: partitions, offsets and who commits them, consumer groups and rebalancing, retention, log compaction) — STUB
  - Kafka Delivery (how Kafka avoids losing or duplicating messages: producer acks, the idempotent producer, transactions, what exactly-once really means in Kafka) — STUB (P2)
  - RabbitMQ (how RabbitMQ routes messages to queues and consumers: exchanges and bindings, ack and nack, prefetch, quorum queues) — STUB
  - Cloud Brokers (what managed message brokers the clouds offer and when to pick each: Azure Service Bus, Amazon SQS and SNS, Event Hubs) — STUB
  - MassTransit (how MassTransit handles messaging in .NET code: consumers, sagas as state machines, the built-in outbox) — STUB (P2)
  - Schema Evolution (how to change a message format without breaking producers and consumers: backward and forward compatibility, Avro and Protobuf, the schema registry) — STUB (P3)
- **Architecture Styles** (how to choose the overall shape of a system and its code: the problem each style solves, how system-level styles relate to code organisation and domain modelling, the trade-offs between them, avoiding architecture for its own sake) — STUB (folder `Architecture/ArchitectureStyles`)
  - Monolith, Modular Monolith, Microservices (how to split a system and what each split costs: monolith, modular monolith, microservices, the distributed monolith, when to move from one to another) — STUB
  - Strangler Fig (how to migrate a monolith step by step instead of a big rewrite: a routing layer in front of old and new code, moving one capability at a time, retiring the old code) — STUB
  - Clean Architecture (how to organise code so business logic does not depend on frameworks and databases: the dependency rule, the layers from domain to infrastructure, use cases, when it turns into over-engineering) — STUB
  - Vertical Slice Architecture (why to organise code by feature instead of by layer: one slice per request, how it differs from layered architecture, what code still stays shared) — STUB (P2)
  - Hexagonal Architecture (how to keep the core of an application independent of the outside world: ports and adapters, driving vs driven sides, how it compares with Clean and Onion) — STUB (P3)
  - Domain-Driven Design (how to model software around the business domain: ubiquitous language, core vs supporting subdomains, strategic vs tactical design, when DDD is worth it) — STUB
  - Bounded Contexts (how to split a large domain into parts with their own model and language: what a bounded context is, context mapping, the anti-corruption layer) — STUB
  - Aggregates (how to group domain objects so business rules stay consistent: entities vs value objects, the aggregate root, aggregates as consistency boundaries, why aggregates should stay small) — STUB
  - Domain Events (how one part of the domain tells others that something happened: what a domain event is, raising and dispatching them, domain events vs integration events) — STUB
  - CQRS (why to separate the code that changes data from the code that reads it: commands vs queries, separate read models, when CQRS pays off and when it only adds code) — STUB
  - Event Sourcing (why to store every change to an entity instead of its current state: the event store, rebuilding state from events, snapshots, event versioning) — STUB
- **System Design** (how to turn requirements into a large system that works: functional vs non-functional requirements, the main building blocks and how they combine, trade-offs between latency, consistency and cost) — STUB (folder `Architecture/SystemDesign`)
  - Back-of-the-Envelope Estimation (how to estimate the size of a system quickly in an interview: QPS, storage, memory, latency numbers every engineer should know) — STUB
  - Scaling and Load Balancing (how a service handles more traffic: scaling up vs out, stateless services, L4 vs L7 load balancing, balancing algorithms, SSL termination) — STUB
  - Sharding and Replication (how to spread data across several machines: replication for reads and availability, leader and followers, synchronous vs asynchronous replication and replication lag, sharding for size and writes, choosing a shard key and avoiding hot shards, table partitioning inside one database) — STUB
  - Consistent Hashing (how to spread keys across servers so adding a server moves only a few keys: why hash mod N breaks, the hash ring, virtual nodes) — STUB (P2)
  - Rate Limiting (how to stop one client from overloading a service: token bucket, fixed and sliding windows, where to put the limiter, the 429 response and `Retry-After`, built-in rate limiting in ASP.NET Core) — STUB
  - API Gateway (what a single entry point in front of services does and what it costs: routing requests to services, handling cross-cutting concerns like authentication and rate limits in one place, service discovery, the BFF pattern, YARP in .NET, the extra hop and the risk of a gateway that grows business logic) — STUB
  - Availability (how to measure and raise availability: what each extra nine means in downtime per year, availability of parts in a chain vs in parallel, redundancy, single points of failure) — STUB
  - Multi-Tenancy (how one system serves many customers and keeps their data apart: database per tenant, schema per tenant, row per tenant, noisy neighbours) — STUB (P2)
  - CDN (how a CDN brings content closer to users: edge caches, static vs dynamic content, TTL and cache invalidation) — STUB (P3)
- **System Design Cases** (how to work through a system design task step by step: clarifying requirements, estimates, high-level design, low-level design, discussing trade-offs, common mistakes in the interview) — STUB (P2; each note under it is one worked design: requirements → estimates → HLD → LLD → trade-offs) (folder `Architecture/SystemDesignCases`)
  - URL Shortener (how to design a service that turns long URLs into short ones: generating unique short codes, the redirect flow, caching for a read-heavy load, counting clicks) — STUB
  - Rate Limiter Service (how to design a rate limiter shared by many instances of many services: counters in a shared store and updating them atomically, accuracy vs added latency, failing open or closed when the store is down, configuring rules per client and per endpoint) — STUB
  - Notification System (how to design a system that sends email, SMS and push notifications: fan-out through a queue, templates and user preferences, retries without sending twice, per-user limits) — STUB
  - News Feed (how to design a feed of posts from the people a user follows: fan-out on write vs on read, the celebrity problem, feed caching, ranking and pagination) — STUB
  - Chat System (how to design real-time messaging between users: WebSocket connection servers, storing messages and keeping their order, online presence, group chats, delivery to offline users) — STUB
  - Payment System (how to design a system that charges money without losing or doubling a payment: the flow with an external payment provider, idempotent payment requests, a ledger, provider webhooks, reconciliation) — STUB
  - Search Platform (how to design full-text search over a large dataset: the indexing pipeline, keeping the index in sync with the source data, full rebuilds without downtime, relevance) — STUB
  - Subscription Platform (how to design subscriptions and billing for hundreds of millions of users: plans and the subscription lifecycle, recurring billing, checking entitlements at scale, renewals and failed payments) — STUB
  - File Processing Pipeline (how to design a system that accepts uploads and processes them in the background: uploading straight to object storage, a queue, workers, reporting progress, failed files) — STUB
  - Job Scheduler (how to design a service that runs jobs at a set time or on a schedule: storing jobs, picking due jobs without running one twice, scaling workers, retries and missed runs) — STUB (P3)
- **Technical Leadership** (what a tech lead does beyond writing code: how the role differs from senior engineer and manager, setting technical direction for a team, balancing delivery speed and quality, how the leadership practices fit together) — STUB (placement to confirm) (folder `Architecture/TechLeadership`)
  - Architecture Decision Records (how to record why an architectural decision was made: what an ADR contains, when to write one, statuses and superseding an old decision, keeping ADRs next to the code) — STUB
  - Code Review (how to review code so it improves both the code and the team: what to look at first, the tone of comments, pull request size, review turnaround, leaving style to automated checks) — STUB
  - Technical Debt (what technical debt is and how to manage it: kinds of debt, making it visible, deciding what to pay back first, balancing it against feature work) — STUB
  - Estimation and Planning (how to estimate and plan work so a team can commit to it: breaking work down into pieces that can be estimated, estimating in ranges instead of single numbers, spikes and proofs of concept for unknown work, showing uncertainty and risk in a plan, re-planning when an estimate turns out wrong) — STUB
  - Incident Management and Postmortems (how a team handles a production incident and learns from it: roles and communication during an outage, mitigating before finding the root cause, blameless postmortems, follow-up actions) — STUB
  - Technical Proposals (how to propose a technical change so others can review it: RFCs, design docs, C4 diagrams, showing the alternatives considered) — STUB (P2)
  - Stakeholder Communication (how to talk about technical work with people who are not engineers: the language of cost, risk and time, disagreeing with a decision, saying no) — STUB (P2)
  - Mentoring and Onboarding (how to help new and junior engineers become productive: an onboarding plan, pairing, giving feedback, growing people by delegating work) — STUB (P2)

Behavioral interview stories (STAR) are personal and stay outside this public vault.

## Security — P2
- **Web Application Security** (how to reason about the security of a web application as a whole: threat modeling, the attack surface, trust boundaries, defense in depth and least privilege, how the security notes connect) — STUB (folder `Security/WebSecurity`)
  - OWASP Top 10 (what the most common web application vulnerabilities are and how a .NET app defends against them: what the OWASP Top 10 is, broken access control, injection and parameterized queries, cross-site scripting, cross-site request forgery and antiforgery tokens with cookie auth, security misconfiguration) — STUB
  - OAuth 2.0 and OpenID Connect (how an app gets access to an API on a user's behalf and how it learns who the user is: roles in OAuth, the authorization code flow with PKCE, access vs ID tokens, what OpenID Connect adds) — REWRITE
  - JWT (what a JWT is and how an API trusts one without asking anyone: header, payload and signature, claims and what to validate, signing with a shared key vs a key pair, expiry and why a JWT cannot be revoked, refresh tokens) — REWRITE
  - Password Hashing and Secrets Management (how to store passwords so a leaked database does not leak them and where an app keeps its secrets: why a fast hash is wrong, salts, slow hashes such as PBKDF2, bcrypt and Argon2, keeping secrets out of code, config files and Git, user secrets in development, what to do when a secret leaks) — STUB
  - Service-to-Service Auth (how one service proves who it is to another when no user is involved: API keys and their limits, the client credentials flow, tokens with an audience and scopes, mTLS, passing the user's identity on to a downstream service) — STUB
  - RBAC vs ABAC (how to model who may do what as a system grows: role-based access control, attribute-based access control, when roles stop being enough) — STUB (P3)
  - Encryption (how to protect data on disk and on the wire: encryption at rest, encryption in transit, symmetric vs asymmetric encryption, key management) — STUB (P3)
  - Personal Data Protection (how to handle personal data safely and lawfully: what counts as PII, GDPR basics, keeping personal data out of logs) — STUB (P3)

## DevOps — P2
- **Containers** (why teams ship services as containers and how the parts fit together: the same artifact in every environment, the path from code to image to a running pod, how Docker, an image registry and Kubernetes divide the work, when Kubernetes is worth its complexity vs a simpler managed host) — STUB (folder `DevOps/Kubernetes`)
  - Docker (what a container is and why it is not a VM: namespaces and cgroups sharing one kernel, image vs container, how image layers and the build cache work, writing a Dockerfile, volumes and port mapping, running several services locally with Docker Compose) — STUB
  - Container Images (how to build a small and safe image for a .NET service: multi-stage builds that keep the SDK out of the runtime image, choosing a base image such as chiseled or Alpine, running as a non-root user, building an image with `dotnet publish` without a Dockerfile, rebuilding when the base image gets security patches) — STUB
  - Kubernetes Basics (what Kubernetes does and why you need an orchestrator: desired state and the reconciliation loop, the control plane and worker nodes, how the scheduler places work on nodes, declarative manifests and `kubectl apply`, namespaces) — STUB
  - Kubernetes Workloads (how an app is described and run in Kubernetes: the Pod as the unit that runs containers, a Deployment that keeps N replicas running, a Service for a stable address, Ingress for HTTP from outside the cluster, ConfigMap and Secret for configuration) — STUB
  - Health Probes (how Kubernetes decides to restart a container or stop sending it traffic: liveness vs readiness vs startup probes, what happens when each one fails, HTTP, TCP and command probes, timing and failure thresholds) — STUB
  - Resource Limits (how Kubernetes shares CPU and memory between pods and what happens when a pod wants too much: requests vs limits, why a pod gets OOMKilled, CPU throttling, QoS classes and which pods are evicted first) — STUB
  - Autoscaling (how a cluster grows and shrinks with load: HPA scaling pods on metrics, Cluster Autoscaler adding and removing nodes, KEDA scaling on queue length and other events) — STUB
  - Helm (why plain manifests get hard to manage and how Helm packages them: charts and templates, values files per environment, releases, upgrades and release history, chart repositories) — STUB
  - Kubernetes Troubleshooting (how to find out why a pod does not run: reading `kubectl describe`, events and logs, CrashLoopBackOff, Pending pods, ImagePullBackOff) — STUB (P3)
- **CI/CD** (how code gets from a commit to production automatically and safely: continuous integration vs continuous delivery vs continuous deployment, the stages of a pipeline from build and test to deploy, building one artifact and promoting it through environments, quality gates, how the CI/CD notes connect) — STUB (folder `DevOps/CiCd`)
  - Deployment Strategies (how to ship a new version without downtime and undo it fast: rolling updates, blue-green, canary releases, rolling back a bad release) — STUB
  - Feature Flags (how to turn a feature on or off without a deploy: separating deploy from release, release vs ops vs experiment flags, gradual rollout to a share of users, flag debt and removing old flags, `Microsoft.FeatureManagement` in .NET) — STUB
  - Database Migrations in Pipelines (how a deployment pipeline applies database migrations safely: running migrations as a separate pipeline step vs at app startup, why startup migrations go wrong with several instances, idempotent migration scripts, the order of the migration step and the deploy step, a migration that fails halfway) — STUB
  - GitOps (how a cluster deploys itself from Git: Git as the single source of truth, pull-based sync vs a pipeline pushing changes, drift detection, Argo CD and Flux) — STUB (P3)
  - Branching Strategies (how a team branches code and why it shapes delivery speed: trunk-based development with short-lived branches vs GitFlow with long-lived release branches, merge pain from long branches) — STUB (P3)
  - Supply Chain Security (how to trust the code and images you ship: scanning dependencies and container images for known vulnerabilities, an SBOM that lists what is inside a build, signing images and checking signatures before deploy) — STUB (P3)
- **Observability** (how to tell what a running system is doing and why it broke without shipping new code: monitoring vs observability, how telemetry, dashboards, alerts and SLOs fit into one workflow, the cost of telemetry, high cardinality and sampling) — STUB (folder `DevOps/Monitoring`)
  - Logs, Metrics, Traces (what the three kinds of telemetry are and which question each one answers: logs vs metrics vs traces, how they link to each other, OpenTelemetry as one standard to collect and export them) — STUB
  - Structured Logging (why logs should be data and not plain text: structured fields and message templates, why string interpolation in a log call loses the fields, log scopes, Serilog, correlating all log lines of one request) — STUB
  - Metrics (what to measure about a service and how to read it: RED for requests, USE for resources, the four golden signals, why percentiles beat averages) — STUB
  - Prometheus (how Prometheus collects and queries metrics: the pull model and scraping, basic PromQL, Grafana dashboards) — STUB
  - Distributed Tracing (how to follow one request across many services: traces and spans, context propagation between services, creating spans in .NET with `ActivitySource`) — STUB
  - Service Level Objectives (how to state how reliable a service must be and when to stop shipping features: SLI vs SLO vs SLA, error budgets) — STUB
  - Alerting (what deserves to wake someone up: alerting on symptoms users feel, alert noise and fatigue, on-call) — STUB (P3)
- **Infrastructure as Code** (why infrastructure should live in code instead of being clicked together in a console: repeatable environments, review and history in Git, declarative desired state vs imperative scripts, running infrastructure changes through a pipeline, where Terraform, Bicep and Pulumi fit) — STUB (P3) (folder `DevOps/InfrastructureAsCode`)
  - Terraform (how Terraform builds infrastructure from code: plan and apply, the state file and why it must be shared and locked, modules for reuse) — STUB
  - Bicep (how to describe Azure resources as code with Bicep: how it compiles to ARM templates, parameters and modules, why it needs no state file, what-if before a deploy, Bicep vs Terraform) — STUB

## Cloud — P3
- **Cloud Fundamentals** (what the cloud changes compared with running your own servers: the shared responsibility model, regions and availability zones, pay-as-you-go pricing and elasticity, vendor lock-in, how Azure and AWS name the same services) — STUB (folder `Cloud/CloudFundamentals`)
  - Cloud Storage (how to choose where a cloud service keeps its files and data: object storage such as Blob Storage and S3, block and file storage, storage tiers and what they cost, managed databases vs running your own) — STUB
  - Serverless (how code runs without managing servers: functions triggered by events, Azure Functions and AWS Lambda, cold starts, execution time limits, scaling to zero) — STUB
  - Compute Options (how to choose where to run a service: VM vs PaaS vs containers vs serverless, what you still manage in each, what each one costs) — STUB
  - Cloud Networking (how cloud resources reach each other and the internet safely: VNet or VPC and subnets, private endpoints that keep traffic off the internet, NAT for outbound traffic) — STUB
  - Managed Identity and Secrets (how a service gets credentials without secrets in code or config: managed identity, Key Vault and Secrets Manager, secret rotation) — STUB
  - Disaster Recovery (how to keep a system working when a whole region fails: RPO vs RTO and how they drive the design, backups and restore tests, active-passive vs active-active across regions, failover and failback, geo-replication of the database) — STUB
  - Cloud Cost Optimization (why cloud bills grow and how to cut them: right-sizing, reserved and spot capacity, shutting down idle resources, data egress costs, cost tags and budgets) — STUB

## Computer Science — P2
- **Data Structures and Algorithms** (how to pick the right data structure for a job and why it decides speed: arrays vs linked lists, stacks and queues, the trade-offs between lookup, insert and memory, how .NET collections map to the classic structures) — STUB (folder `Computer Science/DataStructures`)
  - Big-O (how to estimate how an algorithm's cost grows with the input: time vs space complexity, common classes from constant to exponential, best vs average vs worst case, amortized cost) — STUB
  - Hash Tables (how a hash table finds a value in constant time: hashing keys into buckets, collisions with chaining vs open addressing, load factor and resizing, why the worst case is linear) — STUB
  - Trees and Graphs (how trees and graphs store connected data: binary trees and binary search trees, why trees must stay balanced, adjacency list vs adjacency matrix, directed, undirected and weighted graphs) — STUB
  - Heaps (how a heap always hands out the smallest or largest item fast: a binary heap stored in an array, the cost of insert and extract, priority queues in .NET with `PriorityQueue<TElement, TPriority>`) — STUB
  - Tries (how a trie stores strings by their shared prefixes: node structure, insert and prefix lookup, autocomplete as the classic use, memory cost vs a hash set) — STUB (P3)
  - Sorting (how the main sorting algorithms work and which one to pick: quicksort, merge sort, heapsort, stable vs unstable sorts, why comparison sorts cannot beat n log n, counting sort, what `Array.Sort` uses in .NET) — STUB
  - Binary Search (how to halve the search space instead of scanning: binary search on a sorted array, off-by-one bugs in the bounds, finding the first or last match, binary search on the answer) — STUB
  - LRU Cache (how to build a cache that evicts the least recently used item in constant time: why a hash map alone is not enough, a hash map plus a doubly linked list, the steps of get and put, LFU as a variation with frequency buckets) — STUB
- **Algorithm Patterns** (how to tell which pattern solves an unfamiliar problem: recognizing a pattern from constraints and trigger phrases, reading the input size to guess the target complexity, a step-by-step approach from brute force to the pattern, talking through the solution) — STUB (folder `Computer Science/AlgorithmPatterns`)
  - Two Pointers and Sliding Window (how to scan an array or string in one pass instead of nested loops: two pointers moving toward each other on a sorted array, same-direction pointers for in-place removal, fixed and variable sliding windows) — STUB
  - Prefix Sum and Hash Map Counting (how to answer range and count questions without rescanning: prefix sums for range sums, counting with a hash map, subarray sum equals k as the classic combination, frequency counts for anagrams) — STUB
  - Intervals (how to solve problems about overlapping ranges: sorting by start, merging overlapping intervals, inserting an interval, counting how many intervals overlap at once) — STUB
  - Linked List Techniques (how to solve linked list problems without extra memory: fast and slow pointers for cycles and the middle node, reversing a list in place, the dummy head trick) — STUB
  - Tree Traversal (how to visit every node of a tree and which order to choose: DFS pre-order, in-order and post-order, BFS level by level, recursion vs an explicit stack, backtracking as DFS over a tree of choices for subsets, permutations and combinations) — STUB
  - Graph Algorithms (how to walk and search a graph: BFS for shortest paths in unweighted graphs, DFS and cycle detection, Dijkstra for weighted shortest paths, topological sort for dependencies, union-find for connected components) — STUB
  - Heap Patterns (when a heap makes a problem faster than sorting: top-k elements, two heaps for a running median, k-way merge of sorted lists) — STUB
  - Dynamic Programming (how to spot overlapping subproblems and solve each one only once: memoization vs tabulation, 1D problems, knapsack, 2D problems over strings and grids) — STUB
  - Greedy (when the best local choice gives the right global answer and how to check it: the greedy choice property, classic greedy problems like jump game and gas station, how to tell greedy from dynamic programming) — STUB
  - Bit Manipulation (how to solve problems with bits instead of extra memory: AND, OR, XOR and shifts, XOR to find the single number, checking, setting and clearing a bit, counting set bits, bit masks for subsets) — STUB (P3)

## AI and ML — P3

Running example for all notes: a learning project, AI search over a small catalog of guided tours
(.NET, Microsoft.Extensions.AI, pgvector). Notes stay `publish: false` until the author decides.

### LLM — folder `LLM`
- **LLM Fundamentals** (what happens when you call an LLM and what you pay for: tokens and the context window, what temperature and top_p change, the max output tokens limit, how cost is counted for input and output tokens, what reasoning mode adds, how to choose a model for a task) — REWRITE
  - Tokenization (how text turns into the tokens a model reads and bills: how BPE builds and splits tokens, why each model has its own vocabulary, counting tokens in .NET before a call) — REWRITE
  - Sampling (how the model picks each next token and which knobs change the pick: top_k, frequency and presence penalties, a seed for repeatable output, logprobs to see how sure the model is, stop sequences) — REWRITE
- **LLM Internals** (what happens inside a model while it generates text and why that drives latency: the transformer, what attention computes, the KV cache and the work it saves, prefill vs decode and what each means for latency) — REWRITE
- **Model Adaptation** (how to make a general model good at your task and which way to pick: prompting vs RAG vs fine-tuning, running local or self-hosted models, quantization to fit a model into less memory, serving a model yourself) — REWRITE
  - Fine-Tuning (how fine-tuning changes a model's weights and when it pays off: full fine-tuning vs LoRA adapters, preparing a training dataset, supervised vs preference tuning such as DPO, overfitting and forgetting what the base model knew) — REWRITE
  - (Quantization and Model Serving merged into Model Adaptation as sections)
- **Prompt Engineering** (how to get reliable answers from a model and keep prompts maintainable: what a prompt is made of, versioning and testing prompts like code, structured output with a JSON schema and constrained decoding, validating the answer and retrying when it fails, how the prompt notes connect) — REWRITE
  - Prompt Techniques (which ways of writing a prompt make answers better and why: clear instructions and a role in the system prompt, few-shot examples, asking the model to reason step by step, where to put long documents in the prompt, letting the model say it does not know) — REWRITE
  - (Constrained Decoding merged into Prompt Engineering as a section)
- **AI Agents** (what turns an LLM into an agent and how to keep it under control: tool calling and the agent loop of calling a tool and reading its result, stopping conditions and step limits, why writes need a human in the loop, how the agent notes connect) — REWRITE
  - Model Context Protocol (how MCP lets a model use your tools and data through one protocol: hosts, clients and servers, tools vs resources vs prompts, the stdio and HTTP transports, writing an MCP server in .NET, what to check before trusting a third-party server) — REWRITE
  - Context Engineering (how to decide what the model sees on each call: what goes into the context window and in which order, compacting a long history, agent memory that outlives one conversation, the harness around the model) — REWRITE
  - Agent Patterns (which common shapes agent systems take and when each fits: when a fixed workflow beats a free agent, ReAct, plan-and-execute, reflection where the model checks its own work, an orchestrator handing work to sub-agents) — REWRITE
  - Agent Frameworks (what an agent framework gives you over a hand-written loop and how to choose one: Microsoft.Extensions.AI and its tool calling, Semantic Kernel, Microsoft Agent Framework, graph-based frameworks like LangGraph, the cost of the extra abstraction) — REWRITE
  - AI-Assisted Development (how to work with a coding agent so its code can be trusted: splitting work into small tasks the agent can finish, giving the agent project rules and context, writing a task with its edge cases, tests as the check on generated code, reviewing generated code) — STUB
- **LLM Operations** (how to run an LLM feature in production without surprises: an LLM gateway in front of providers, caching, observability, keeping cost under control, graceful degradation when the model is slow or down) — REWRITE
  - Semantic Caching (how to reuse an answer when the same question comes in different words: exact-match vs semantic cache, matching questions by embedding similarity and choosing the threshold, the risk of serving a wrong or stale answer, prompt caching on the provider side) — REWRITE
  - LLM Observability (what to record around every LLM call and why: tracing prompts, tool calls and responses, token usage per request, latency including time to first token, the OpenTelemetry GenAI conventions) — REWRITE
  - Model Routing (how to send each request to the cheapest model that can handle it: cheap vs strong model, cascades that escalate when the answer is weak, an LLM gateway in front of providers, fallbacks when a provider fails, routing by task) — REWRITE
- **LLM Security** (how an LLM feature can leak data or be turned against you: personal data in prompts and answers, prompt injection, using synthetic data instead of real data) — REWRITE
  - Prompt Injection (how text from a user or a document can take over the model and how to limit the damage: direct vs indirect injection, why the model cannot tell instructions from data, least privilege for tools, separating trusted from untrusted content, checking the output before acting on it) — REWRITE
  - PII Redaction (how to keep personal data out of the model, logs and cache: finding PII with patterns and NER, masking vs reversible placeholders, redacting before the call and restoring after, checking the answer for leaked personal data) — REWRITE

### Retrieval — folder `Retrieval`
- **Vector Search** (how to find text by meaning instead of by exact words: embeddings, storing and searching them with pgvector and an HNSW index, chunking documents before embedding) — REWRITE
  - Embedding Models (how an embedding model turns text into a vector and how to pick one: what the vector captures, cosine similarity vs dot product, dimensions and their storage cost, normalization, multilingual models) — REWRITE
  - Vector Indexes (how a database finds the nearest vectors fast without scanning them all: exact vs approximate search, how HNSW works and its tuning knobs, IVFFlat, the recall vs speed trade-off) — REWRITE
  - Chunking (how to split documents into pieces that retrieve well: why chunk size matters, fixed-size vs structure-aware splitting by headings and paragraphs, overlap between chunks, keeping metadata and context with each chunk) — REWRITE
  - Ingestion Pipeline (how documents get from their source into a searchable index and stay in sync: load, parse, clean, chunk, embed, upsert, re-indexing changed documents, handling deletes, moving to a new embedding model version) — REWRITE
- **Hybrid Search** (why vector search alone misses results and how to combine it with keyword search: full-text search next to vector search, merging the lists with RRF, hard filters, what to do on zero results, removing duplicates) — REWRITE
  - Full-Text Search (how keyword search finds and ranks documents: the inverted index, tokenizing and stemming, BM25 and why it beats plain term counts, full-text search in PostgreSQL with tsvector and a GIN index) — REWRITE
  - (BM25 merged into Full-Text Search as a section)
  - Rank Fusion (how to merge ranked lists from different search engines into one: why raw scores cannot be compared, Reciprocal Rank Fusion and its k constant, weighted and score-based fusion) — REWRITE
- **Query Understanding** (how to turn a messy user question into a precise search: extracting intent into structured filters, HyDE that searches with a generated hypothetical answer) — REWRITE
  - Query Rewriting (how rewriting a query before search finds more of the right results: fixing typos and expanding synonyms, turning a follow-up question into a standalone one, multi-query search with several phrasings) — REWRITE
- **Reranking** (why a second, slower ranking step improves the top results: cross-encoder rerankers vs embedding similarity, LLM listwise reranking) — REWRITE
- **RAG** (how to answer from your own documents instead of the model's memory: the RAG flow from question to retrieval to answer, putting retrieved chunks into the prompt, citing sources, checking that an answer is grounded before it is shown, telling retrieval failures from generation failures) — REWRITE
  - RAG Patterns (which RAG variants handle the questions plain RAG fails on: agentic RAG, multi-hop RAG, Self-RAG, Corrective RAG, GraphRAG) — REWRITE

### Recommendations — folder `Recommendations`
- **Recommender Systems** (how to suggest items a user will want: content-based vs collaborative approaches, the signals a recommender learns from, how recommendations differ from search, the cold start problem for new users and items, how the recommendation notes connect) — REWRITE
  - Collaborative Filtering (how to recommend from what similar users did: user-based vs item-based filtering, the user-item matrix and its sparsity, matrix factorization, implicit vs explicit feedback) — REWRITE
  - Recommendation Pipeline (how a production recommender splits the work into stages: candidate generation, filtering, scoring and ranking, re-ranking for business rules, computing offline vs in real time) — REWRITE
  - Diversity (why the most relevant list can still be a bad list and how to fix it: the diversity vs relevance trade-off, MMR, novelty and serendipity, popularity bias) — REWRITE

### Evaluation — folder `Evaluation`
- **LLM Evaluation** (how to know whether an LLM feature is good and whether a change made it better: offline vs online evaluation, golden sets, evaluating retrieval and generation separately, ablations that change one thing at a time, queries that have no answer, running evals in CI, how the evaluation notes connect) — REWRITE
  - Retrieval Metrics (how to measure whether search returns the right documents: precision and recall at k, MRR, nDCG and graded relevance, offline metrics vs online signals like clicks) — REWRITE
  - LLM-as-a-Judge (how to use a model to grade another model's answers and when to trust it: pointwise vs pairwise grading, writing a rubric, judge biases like position and length, checking the judge against human labels) — REWRITE
  - LLM Benchmarks (what public benchmarks measure and why they rarely predict how a model does on your product: what common LLM benchmarks test, MTEB for embeddings, Arena and human preference rankings, data contamination, benchmarks that top models have saturated) — REWRITE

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
- Concurrency Tokens ← optimistic vs pessimistic: EF Core rowversion and DbUpdateConcurrencyException (from Transactions and Isolation Levels, 2026-12-16)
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

- Span and Memory ← `stackalloc` for small temporary buffers, why a `Span<T>` cannot live across an `await` (from the topic-map scope review, 2026-12-19)

## Proposals

New notes suggested by `/note`, for the author to review in a batch:
`- <title> (<scope>) — folder <folder> (from <source note>, <date>)`.

- Signaling Primitives (`Monitor.Wait`/`Pulse`, `ManualResetEventSlim`, `CountdownEvent`, `Barrier`, `SpinLock`: how threads wait for a signal rather than a lock) — folder Programming/Concurrency (from Locks and Synchronization, 2026-12-17)
- Custom IValueTaskSource (implementing a reusable operation object with `ManualResetValueTaskSourceCore<T>`) — folder Programming/Concurrency (from ValueTask, 2026-12-19)
- Unsafe Code and Interop (pointers, `fixed`, pinning, `Memory<T>.Pin`, `MemoryMarshal`, P/Invoke buffers) — folder Programming/Runtime (from Span and Memory, 2026-12-19)
- Memory Leak Tests (`WeakReference` + `GC.Collect` in unit tests, Debug lifetime extension of locals) — folder Programming/Testing (from Memory Leaks, 2026-12-19)
- Comparison and Ordering (`IComparable<T>`, `IComparer<T>`, `Comparer<T>.Default`, keeping `CompareTo` consistent with `Equals`, sort stability) — folder Programming/CSharp (from Equality and Hashing, 2026-12-19)
- Service Registration (how the container picks an implementation: several registrations and `IEnumerable<T>`, `TryAdd`, keyed services, open generics, factories, decorators, third-party containers, circular dependencies) — folder Programming/DotNet (from Dependency Injection, 2026-12-19)
- REST API Design (how to design an HTTP API that clients find predictable: what makes an API RESTful, resources and representations, designing resource URLs, the Richardson maturity model) — folder Networks/ApiStyles (from the topic-map scope review, 2026-12-19)
- ADO.NET and SqlClient (how a .NET app talks to SQL Server without an ORM: connections and the connection pool, commands and parameters, readers, when Dapper or plain ADO.NET beats EF Core) — folder Data Persistence/RelationalDatabases (from the topic-map scope review, 2026-12-19)
- Stored Procedures and Views (when logic and queries belong in the database: views, stored procedures and functions, what they cost in deployment and testing) — folder Data Persistence/RelationalDatabases (from the topic-map scope review, 2026-12-19)
- Temp Tables vs Table Variables (where to keep intermediate rows inside SQL Server: temp tables, table variables, statistics and recompiles, when each fits) — folder Data Persistence/RelationalDatabases (from the topic-map scope review, 2026-12-19)
