---
publish: true
title: Concurrency & Parallelism
created: 2026-12-14T16:30:47.681Z
modified: 2026-12-14T16:30:47.681Z
published: 2026-12-14T16:30:47.681Z
tags:
  - FolderNote
banner: attachments/banners/aurora.svg
color: "#0ea5e9"
order: 5
banner_y: 0.5
---

> [!abstract] Scope
> Как .NET выполняет код одновременно и не ломает общие данные. Порядок чтения: потоки и Thread Pool → гонки, блокировки и deadlock → async/await изнутри (state machine, Task, ValueTask, отмена, SynchronizationContext) → async streams и thread pool starvation → параллельные циклы, concurrent collections и Channels → модель памяти и таймеры. Начни с [[Multithreading]] и [[Async and Await|Asynchronous Execution]]: остальные заметки углубляют их разделы. Подтема [[Programming/index|Programming]].

## Contents

<div class="fd"><div class="fd-total" style="--fd-rgb: 63, 182, 168;"><div class="fd-cap"><span>1/20 done</span><span>5%</span></div><div class="fd-bar"><div class="fd-fill" style="width: 5%;"></div><div class="fd-fill-wip" style="width: 85%;"></div></div><div class="fd-legend"><span class="fd-lg done">1 done</span><span class="fd-lg wip">17 in progress</span><span class="fd-lg new">2 new</span></div></div><ul class="fd-list"><li class="fd-item"><a aria-label="Multithreading" data-tooltip-position="top" href="Programming/Concurrency/Multithreading.md" class="internal-link">Multithreading</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Threads and the Thread Pool" data-tooltip-position="top" href="Programming/Concurrency/Threads and the Thread Pool.md" class="internal-link">Threads and the Thread Pool</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Race Conditions" data-tooltip-position="top" href="Programming/Concurrency/Race Conditions.md" class="internal-link">Race Conditions</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Locks and Synchronization" data-tooltip-position="top" href="Programming/Concurrency/Locks and Synchronization.md" class="internal-link">Locks and Synchronization</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Deadlocks" data-tooltip-position="top" href="Programming/Concurrency/Deadlocks.md" class="internal-link">Deadlocks</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Async and Await" data-tooltip-position="top" href="Programming/Concurrency/Async and Await.md" class="internal-link">Async and Await</a><span class="fd-pill done">Done</span></li><li class="fd-item"><a aria-label="Async State Machine" data-tooltip-position="top" href="Programming/Concurrency/Async State Machine.md" class="internal-link">Async State Machine</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Task and TaskScheduler" data-tooltip-position="top" href="Programming/Concurrency/Task and TaskScheduler.md" class="internal-link">Task and TaskScheduler</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="ValueTask" data-tooltip-position="top" href="Programming/Concurrency/ValueTask.md" class="internal-link">ValueTask</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="CancellationToken" data-tooltip-position="top" href="Programming/Concurrency/CancellationToken.md" class="internal-link">CancellationToken</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="SynchronizationContext and ConfigureAwait" data-tooltip-position="top" href="Programming/Concurrency/SynchronizationContext and ConfigureAwait.md" class="internal-link">SynchronizationContext and ConfigureAwait</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Async Streams" data-tooltip-position="top" href="Programming/Concurrency/Async Streams.md" class="internal-link">Async Streams</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Thread Pool Starvation" data-tooltip-position="top" href="Programming/Concurrency/Thread Pool Starvation.md" class="internal-link">Thread Pool Starvation</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Concurrent Collections" data-tooltip-position="top" href="Programming/Concurrency/Concurrent Collections.md" class="internal-link">Concurrent Collections</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Parallel Programming" data-tooltip-position="top" href="Programming/Concurrency/Parallel Programming.md" class="internal-link">Parallel Programming</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Channels" data-tooltip-position="top" href="Programming/Concurrency/Channels.md" class="internal-link">Channels</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Memory Model and volatile" data-tooltip-position="top" href="Programming/Concurrency/Memory Model and volatile.md" class="internal-link">Memory Model and volatile</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Timers" data-tooltip-position="top" href="Programming/Concurrency/Timers.md" class="internal-link">Timers</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="TPL Dataflow" data-tooltip-position="top" href="Programming/Concurrency/TPL Dataflow.md" class="internal-link">TPL Dataflow</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Async Method Rules" data-tooltip-position="top" href="Programming/Concurrency/Async Method Rules.md" class="internal-link">Async Method Rules</a><span class="fd-pill new">New</span></li></ul><style>
.fd { margin: 0.5rem 0 1rem; }
.fd-total { margin-bottom: 1rem; }
.fd-cap { display: flex; justify-content: space-between; font-size: 0.76rem; color: var(--text-muted, #9ca3af); margin-bottom: 6px; }
.fd-bar { height: 8px; background: rgba(128, 128, 128, 0.22); border-radius: 999px; overflow: hidden; display: flex; }
.fd-fill { height: 100%; background: rgb(var(--fd-rgb, 63,182,168)); }
.fd-fill-wip { height: 100%; background: rgba(var(--fd-rgb, 63,182,168), 0.4); }
.fd-legend { display: flex; flex-wrap: wrap; gap: 0.9rem; margin-top: 6px; font-size: 0.72rem; color: var(--text-muted, #9ca3af); }
.fd-lg { display: inline-flex; align-items: center; gap: 0.4em; }
.fd-lg::before { content: ""; width: 8px; height: 8px; border-radius: 999px; background: var(--dot, currentColor); }
.fd-lg.done { --dot: rgb(63, 182, 168); }
.fd-lg.wip { --dot: rgba(63, 182, 168, 0.45); }
.fd-lg.new { --dot: rgba(128, 128, 128, 0.5); }
.fd-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 0.75rem; }
.fd-card { position: relative; border: 1px solid rgba(128, 128, 128, 0.22) !important; border-radius: 8px; padding: 0.8rem 0.9rem; background: transparent !important; transition: border-color 120ms, background-color 120ms; }
.fd-card:hover { border-color: rgba(var(--fd-rgb), 0.55) !important; background: rgba(var(--fd-rgb), 0.08) !important; }
.fd-card-head { display: flex; align-items: center; gap: 0.5rem; }
.fd-icon { display: flex; color: rgb(var(--fd-rgb)); }
.fd-icon svg { width: 20px; height: 20px; }
.fd-name { font-weight: 600; font-size: 0.92rem; color: rgb(var(--fd-rgb)); }
.fd-card-cap { display: flex; justify-content: space-between; font-size: 0.72rem; color: var(--text-muted, #9ca3af); margin: 0.55rem 0 0.3rem; }
.fd-card .fd-fill { background: rgb(var(--fd-rgb)); }
.fd-card .fd-fill-wip { background: rgba(var(--fd-rgb), 0.4); }
.fd-link { position: absolute; inset: 0; }
.fd-link a { position: absolute; inset: 0; font-size: 0; background: none !important; }
.fd-list { list-style: none; margin: 1rem 0 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.fd-item { display: flex; align-items: center; justify-content: space-between; gap: 0.6rem; padding: 0.35rem 0.5rem; border-radius: 6px; }
.fd-item:hover { background: rgba(128, 128, 128, 0.08); }
.fd-pill { font-size: 0.68rem; padding: 0.12em 0.6em; border-radius: 999px; white-space: nowrap; }
.fd-pill.done { background: rgba(63, 182, 168, 0.18); color: #3fb6a8; }
.fd-pill.wip { background: rgba(63, 182, 168, 0.10); color: #7fd0c6; }
.fd-pill.new { background: rgba(128, 128, 128, 0.15); color: var(--text-muted, #9ca3af); }
.fd-empty { opacity: 0.6; font-size: 0.9rem; }
</style></div>
