---
publish: true
aliases:
  - Programming/Runtime/Memory Management
  - Programming/Runtime/CLR Execution
  - Programming/Runtime/Performance Diagnostics
title: Runtime & Memory
created: 2026-11-09T11:45:57.521Z
modified: 2026-12-14T10:51:34.954Z
published: 2026-12-14T10:51:34.954Z
tags:
  - FolderNote
banner: attachments/banners/aurora.svg
color: "#14b8a6"
order: 3
---

> [!abstract] Overview
> Как .NET хранит данные и исполняет код. Сквозной вопрос топика: где живёт объект, сколько он стоит и когда исчезает. Сначала память: value и reference types, стек и куча, сборка мусора, `IDisposable`, spans, пулы объектов и утечки. Затем исполнение: CLR и JIT, сборки и их загрузка, static-инициализация, reflection. В конце — измерения и диагностика: бенчмарки, профилирование, дампы памяти и настройка GC. Порядок списка ниже — порядок чтения.

## Contents

<div class="fd"><div class="fd-total" style="--fd-rgb: 63, 182, 168;"><div class="fd-cap"><span>2/18 done</span><span>11%</span></div><div class="fd-bar"><div class="fd-fill" style="width: 11.11%;"></div><div class="fd-fill-wip" style="width: 72.22%;"></div></div><div class="fd-legend"><span class="fd-lg done">2 done</span><span class="fd-lg wip">13 in progress</span><span class="fd-lg new">3 new</span></div></div><ul class="fd-list"><li class="fd-item"><a aria-label="Value vs Reference Types" data-tooltip-position="top" href="Programming/Runtime/Value vs Reference Types.md" class="internal-link">Value vs Reference Types</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Stack vs Heap" data-tooltip-position="top" href="Programming/Runtime/Stack vs Heap.md" class="internal-link">Stack vs Heap</a><span class="fd-pill done">Done</span></li><li class="fd-item"><a aria-label="Garbage Collection" data-tooltip-position="top" href="Programming/Runtime/Garbage Collection.md" class="internal-link">Garbage Collection</a><span class="fd-pill done">Done</span></li><li class="fd-item"><a aria-label="IDisposable and Finalizers" data-tooltip-position="top" href="Programming/Runtime/IDisposable and Finalizers.md" class="internal-link">IDisposable and Finalizers</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Spans" data-tooltip-position="top" href="Programming/Runtime/Spans.md" class="internal-link">Spans</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Object Pooling" data-tooltip-position="top" href="Programming/Runtime/Object Pooling.md" class="internal-link">Object Pooling</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Memory Leaks" data-tooltip-position="top" href="Programming/Runtime/Memory Leaks.md" class="internal-link">Memory Leaks</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="CLR and JIT" data-tooltip-position="top" href="Programming/Runtime/CLR and JIT.md" class="internal-link">CLR and JIT</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Assemblies" data-tooltip-position="top" href="Programming/Runtime/Assemblies.md" class="internal-link">Assemblies</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Static Members and Type Initialization" data-tooltip-position="top" href="Programming/Runtime/Static Members and Type Initialization.md" class="internal-link">Static Members and Type Initialization</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Reflection" data-tooltip-position="top" href="Programming/Runtime/Reflection.md" class="internal-link">Reflection</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Benchmarking" data-tooltip-position="top" href="Programming/Runtime/Benchmarking.md" class="internal-link">Benchmarking</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Profiling" data-tooltip-position="top" href="Programming/Runtime/Profiling.md" class="internal-link">Profiling</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="Memory Dumps" data-tooltip-position="top" href="Programming/Runtime/Memory Dumps.md" class="internal-link">Memory Dumps</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="GC Tuning" data-tooltip-position="top" href="Programming/Runtime/GC Tuning.md" class="internal-link">GC Tuning</a><span class="fd-pill wip">In progress</span></li><li class="fd-item"><a aria-label="System.IO.Pipelines" data-tooltip-position="top" href="Programming/Runtime/System.IO.Pipelines.md" class="internal-link">System.IO.Pipelines</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Runtime Host" data-tooltip-position="top" href="Programming/Runtime/Runtime Host.md" class="internal-link">Runtime Host</a><span class="fd-pill new">New</span></li><li class="fd-item"><a aria-label="Library Versioning" data-tooltip-position="top" href="Programming/Runtime/Library Versioning.md" class="internal-link">Library Versioning</a><span class="fd-pill new">New</span></li></ul><style>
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
